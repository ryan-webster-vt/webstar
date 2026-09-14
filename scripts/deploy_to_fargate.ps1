<#
.SYNOPSIS
Starts Docker Desktop, pushes an image to ECR, and updates a scheduled Fargate task.
.DESCRIPTION
Defaults to task family webstar-analytics-td. Automatically finds one matching
EventBridge Scheduler schedule or legacy scheduled rule in the selected region.
If multiple targets match, specify -ScheduleName (and -ScheduleGroup if needed)
or -RuleName (and -TargetId if needed). Discovery requires Scheduler list/get
and EventBridge list permissions; explicit names skip discovery of other targets.
Registers a new revision based on the scheduled revision, then updates the target.
Existing task roles, resources, environment, networking, and schedule are preserved.
The next scheduled run uses the image; this script does not launch a task now.
.EXAMPLE
.\scripts\deploy_to_fargate.ps1
.EXAMPLE
.\scripts\deploy_to_fargate.ps1 -ScheduleName webstar-daily
.EXAMPLE
.\scripts\deploy_to_fargate.ps1 -RuleName webstar-daily
#>
[CmdletBinding()]
param(
    [ValidatePattern('^[A-Za-z0-9_-]+$')]
    [string]$TaskDefinition = 'webstar-analytics-td',
    [string]$ScheduleName,
    [string]$ScheduleGroup = 'default',
    [string]$RuleName,
    [string]$TargetId,
    [string]$ContainerName,
    [string]$Repository = $(if ($env:ECR_REPOSITORY) { $env:ECR_REPOSITORY } else { 'webstar-analytics' }),
    [string]$Region = $(if ($env:AWS_REGION) { $env:AWS_REGION } else { 'us-east-1' }),
    [string]$Profile = $env:AWS_PROFILE,
    [string]$DockerDesktopPath = "$env:ProgramFiles\Docker\Docker\Docker Desktop.exe",
    [ValidateRange(1, 3600)]
    [int]$DockerStartupTimeoutSeconds = 180
)

$ErrorActionPreference = 'Stop'
# Native exit codes are checked explicitly, including expected Docker startup failures.
$PSNativeCommandUseErrorActionPreference = $false
$awsArgs = @('--region', $Region, '--no-cli-pager')
if ($Profile) { $awsArgs += @('--profile', $Profile) }

function Invoke-AwsJson {
    param([string[]]$Arguments)
    $output = & aws @awsArgs @Arguments --output json
    if ($LASTEXITCODE -ne 0) {
        throw "AWS command failed: $($Arguments[0]) $($Arguments[1]). See CLI error above."
    }
    if ($output) { ($output -join "`n") | ConvertFrom-Json }
}

function Test-DockerReady {
    # Windows PowerShell treats native stderr as errors; Docker may be stopped here.
    $ErrorActionPreference = 'Continue'
    & docker info *> $null
    return ($LASTEXITCODE -eq 0)
}

function Write-JsonFile {
    param($Value, [string]$Path)
    $json = ConvertTo-Json -InputObject $Value -Depth 100
    [IO.File]::WriteAllText($Path, $json, [Text.UTF8Encoding]::new($false))
}

function Test-TaskFamily {
    param([string]$Arn)
    return (($Arn -split '/')[-1] -replace ':\d+$', '') -ceq $TaskDefinition
}

function Get-RuleMatches {
    param([string]$Name)
    $targets = Invoke-AwsJson @('events', 'list-targets-by-rule', '--rule', $Name)
    foreach ($candidate in $targets.Targets) {
        if ((Test-TaskFamily $candidate.EcsParameters.TaskDefinitionArn) -and
            (-not $TargetId -or $candidate.Id -ceq $TargetId)) {
            [pscustomobject]@{ Kind = 'Rule'; Name = $Name; Target = $candidate }
        }
    }
}

if (($ScheduleName -and $RuleName) -or ($TargetId -and -not $RuleName)) {
    throw 'Use either -ScheduleName or -RuleName; -TargetId requires -RuleName.'
}
foreach ($command in @('aws', 'docker')) {
    if (-not (Get-Command $command -ErrorAction SilentlyContinue)) {
        throw "$command was not found on PATH. Install AWS CLI v2 and Docker Desktop first."
    }
}

# Find the executor, not just the task family: schedules can pin an older revision.
$matches = @()
if ($ScheduleName) {
    $target = Invoke-AwsJson @('scheduler', 'get-schedule', '--name', $ScheduleName, '--group-name', $ScheduleGroup)
    if (Test-TaskFamily $target.Target.EcsParameters.TaskDefinitionArn) {
        $matches += [pscustomobject]@{ Kind = 'Schedule'; Name = $ScheduleName; Target = $target }
    }
} elseif ($RuleName) {
    $rule = Invoke-AwsJson @('events', 'describe-rule', '--name', $RuleName)
    if (-not $rule.ScheduleExpression) { throw "$RuleName is not a scheduled rule." }
    $matches += @(Get-RuleMatches $RuleName)
} else {
    Write-Host "Finding the scheduled executor for $TaskDefinition in $Region..."
    $listArgs = @('scheduler', 'list-schedules')
    if ($PSBoundParameters.ContainsKey('ScheduleGroup')) { $listArgs += @('--group-name', $ScheduleGroup) }
    $schedules = Invoke-AwsJson $listArgs
    foreach ($summary in $schedules.Schedules) {
        if ($summary.Target.Arn -notlike 'arn:*:ecs:*:cluster/*') { continue }
        $candidate = Invoke-AwsJson @('scheduler', 'get-schedule', '--name', $summary.Name, '--group-name', $summary.GroupName)
        if (Test-TaskFamily $candidate.Target.EcsParameters.TaskDefinitionArn) {
            $matches += [pscustomobject]@{ Kind = 'Schedule'; Name = $summary.Name; Target = $candidate }
        }
    }
    # Legacy scheduled rules live on the default event bus.
    $rules = Invoke-AwsJson @('events', 'list-rules')
    foreach ($rule in $rules.Rules) {
        if ($rule.ScheduleExpression) { $matches += @(Get-RuleMatches $rule.Name) }
    }
}
if ($matches.Count -eq 0) {
    throw "No matching scheduled ECS target for $TaskDefinition. Check -Region/-Profile or specify -ScheduleName or -RuleName."
}
if ($matches.Count -ne 1) {
    $labels = $matches | ForEach-Object { "$($_.Kind): $($_.Name) $($_.Target.GroupName) $($_.Target.Id)" }
    throw "Multiple targets match: $($labels -join '; '). Select -ScheduleName/-ScheduleGroup or -RuleName/-TargetId."
}
$selected = $matches[0]
$target = $selected.Target
$ecs = if ($selected.Kind -eq 'Schedule') { $target.Target.EcsParameters } else { $target.EcsParameters }
$isFargate = $ecs.LaunchType -eq 'FARGATE'
if ($ecs.CapacityProviderStrategy.Count -gt 0) {
    $isFargate = @($ecs.CapacityProviderStrategy | Where-Object {
        $_.capacityProvider -notin @('FARGATE', 'FARGATE_SPOT')
    }).Count -eq 0
}
if (-not $isFargate) { throw 'The scheduled target must explicitly use Fargate capacity.' }
$previousTask = $ecs.TaskDefinitionArn
Write-Host "Selected $($selected.Kind): $($selected.Name), task definition: $previousTask"

$definition = Invoke-AwsJson @('ecs', 'describe-task-definition', '--task-definition', $previousTask, '--include', 'TAGS')
$task = $definition.taskDefinition
if ($task.family -cne $TaskDefinition) { throw 'The selected task definition family does not match.' }
if ('FARGATE' -notin $task.requiresCompatibilities) {
    throw 'The task definition must support FARGATE.'
}
if (($task.runtimePlatform.cpuArchitecture -and $task.runtimePlatform.cpuArchitecture -ne 'X86_64') -or
    ($task.runtimePlatform.operatingSystemFamily -and $task.runtimePlatform.operatingSystemFamily -ne 'LINUX')) {
    throw 'The existing image build targets linux/amd64; this task must use Linux X86_64.'
}
$containers = @($task.containerDefinitions)
if ($ContainerName) {
    $containers = @($containers | Where-Object { $_.name -eq $ContainerName })
}
if ($containers.Count -ne 1) {
    throw 'Specify -ContainerName to select exactly one container from the task definition.'
}

if (-not (Test-DockerReady)) {
    if (-not (Test-Path -LiteralPath $DockerDesktopPath -PathType Leaf)) {
        throw 'Docker Desktop was not found. Supply its location with -DockerDesktopPath.'
    }
    Write-Host 'Starting Docker Desktop...'
    Start-Process -FilePath $DockerDesktopPath -WindowStyle Hidden
    $deadline = (Get-Date).AddSeconds($DockerStartupTimeoutSeconds)
    while (-not (Test-DockerReady)) {
        if ((Get-Date) -ge $deadline) {
            throw 'Docker did not become ready in time. Check Docker Desktop and retry.'
        }
        Start-Sleep -Seconds 3
    }
}

# Use a fresh tag on every deploy so even an unchanged commit can be deployed again.
$tag = "deploy-$(Get-Date -Format 'yyyyMMdd-HHmmss')-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
$originalLocation = Get-Location
try {
    $image = & "$PSScriptRoot\push_to_ecr.ps1" -Repository $Repository -Region $Region -Profile $Profile -Tag $tag -PassThru
} finally {
    Set-Location $originalLocation
}
if (@($image).Count -ne 1 -or [string]::IsNullOrWhiteSpace($image)) {
    throw 'The ECR script did not return exactly one image URI.'
}
$containers[0].image = $image

# Remove response-only fields; retain all task settings and user tags.
foreach ($property in @('taskDefinitionArn', 'revision', 'status', 'requiresAttributes',
    'compatibilities', 'registeredAt', 'registeredBy', 'deregisteredAt')) {
    $task.PSObject.Properties.Remove($property)
}
$userTags = @($definition.tags | Where-Object { $_ -and $_.key -notlike 'aws:*' })
if ($userTags.Count -gt 0) {
    $task | Add-Member -NotePropertyName tags -NotePropertyValue $userTags
}
$jsonPath = [IO.Path]::GetTempFileName()
try {
    Write-JsonFile $task $jsonPath
    $registered = Invoke-AwsJson @('ecs', 'register-task-definition', '--cli-input-json', "file://$jsonPath")
    $newTask = $registered.taskDefinition.taskDefinitionArn
    if (-not $newTask) { throw 'AWS did not return the new task definition ARN.' }
    Write-Host "Previous task definition: $previousTask"
    Write-Host "New task definition: $newTask"

    if ($selected.Kind -eq 'Schedule') {
        # UpdateSchedule replaces omitted options with defaults, so preserve all settings.
        foreach ($property in @('Arn', 'CreationDate', 'LastModificationDate')) {
            $target.PSObject.Properties.Remove($property)
        }
        $target.Target.EcsParameters.TaskDefinitionArn = $newTask
        Write-JsonFile $target $jsonPath
        $null = Invoke-AwsJson @('scheduler', 'update-schedule', '--cli-input-json', "file://$jsonPath")
        $final = Invoke-AwsJson @('scheduler', 'get-schedule', '--name', $target.Name, '--group-name', $target.GroupName)
        if ($final.Target.EcsParameters.TaskDefinitionArn -ne $newTask) {
            throw 'Schedule verification failed: the new revision is not configured.'
        }
        Write-Host "Schedule $($target.Name) now references $image. State: $($final.State)."
    } else {
        $target.EcsParameters.TaskDefinitionArn = $newTask
        Write-JsonFile @{ Rule = $selected.Name; Targets = @($target) } $jsonPath
        $result = Invoke-AwsJson @('events', 'put-targets', '--cli-input-json', "file://$jsonPath")
        if ($result.FailedEntryCount -gt 0) {
            throw "Rule target update failed: $($result.FailedEntries | ConvertTo-Json -Compress)"
        }
        $final = Invoke-AwsJson @('events', 'list-targets-by-rule', '--rule', $selected.Name)
        $verified = @($final.Targets | Where-Object { $_.Id -ceq $target.Id })
        if ($verified.Count -ne 1 -or $verified[0].EcsParameters.TaskDefinitionArn -ne $newTask) {
            throw 'Rule verification failed: the new revision is not configured.'
        }
        Write-Host "Rule $($selected.Name), target $($target.Id) now references $image."
    }
    Write-Host 'The image will run on the next enabled scheduled invocation; no task was started now.'
} finally {
    Remove-Item -LiteralPath $jsonPath -ErrorAction SilentlyContinue
}
