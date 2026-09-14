# Standalone integration checks; no AWS credentials, Docker daemon, or Pester needed.
# Run: powershell -NoProfile -ExecutionPolicy Bypass -File tests/deploy_to_fargate.Tests.ps1
$ErrorActionPreference = 'Stop'
$deployScript = Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts/deploy_to_fargate.ps1'

function Assert-True($Condition, $Message) {
    if (-not $Condition) { throw $Message }
}

function aws {
    $arguments = @($args)
    $global:LASTEXITCODE = 0
    $serviceIndex = 0
    while ($arguments[$serviceIndex] -notin @('ecs', 'scheduler', 'events', 'sts', 'ecr')) {
        $serviceIndex++
        if ($serviceIndex -ge $arguments.Count) { throw 'Unexpected AWS invocation.' }
    }
    $operation = "$($arguments[$serviceIndex]) $($arguments[$serviceIndex + 1])"
    $global:deployTest_calls.Add($operation)
    switch ($operation) {
        'sts get-caller-identity' { return '123456789012' }
        'ecr describe-repositories' { return '{}' }
        'ecr get-login-password' { return 'fake-password' }
        'ecs describe-task-definition' {
            $requested = $arguments[[array]::IndexOf($arguments, '--task-definition') + 1]
            Assert-True ($requested -eq 'arn:aws:ecs:us-east-1:123456789012:task-definition/webstar-analytics-td:7') 'Must clone the scheduled revision.'
            $containers = @(@{
                name = 'pipeline'; image = 'old-image'; environment = @(@{name = 'KEEP'; value = 'yes'})
            })
            if ($global:deployTest_scenario -eq 'ambiguous') { $containers += @{name = 'sidecar'; image = 'sidecar-image'} }
            return (@{
                taskDefinition = @{
                    family = 'webstar-analytics-td'; taskDefinitionArn = $requested; revision = 7
                    status = 'ACTIVE'; registeredBy = 'someone'; compatibilities = @('FARGATE')
                    requiresCompatibilities = @('FARGATE'); executionRoleArn = 'execution-role'
                    taskRoleArn = 'task-role'; cpu = '1024'; memory = '2048'
                    containerDefinitions = $containers
                }
                tags = @(@{key = 'project'; value = 'webstar'})
            } | ConvertTo-Json -Depth 20)
        }
        'ecs register-task-definition' {
            $path = $arguments[[array]::IndexOf($arguments, '--cli-input-json') + 1].Substring(7)
            $global:deployTest_registered = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
            return '{"taskDefinition":{"taskDefinitionArn":"arn:new"}}'
        }
        'scheduler list-schedules' {
            $items = @()
            if ($global:deployTest_scenario -notin @('rule', 'missing')) {
                $items += @{Name = 'daily'; GroupName = 'custom'; Target = @{Arn = 'arn:aws:ecs:us-east-1:123456789012:cluster/webstar'}}
            }
            if ($global:deployTest_scenario -eq 'multiple') { $items += $items[0] }
            return (@{Schedules = $items} | ConvertTo-Json -Depth 20)
        }
        'scheduler get-schedule' {
            if ($global:deployTest_updated) { return ($global:deployTest_schedule | ConvertTo-Json -Depth 20) }
            $family = if ($global:deployTest_scenario -eq 'wrong-family') { 'other-td' } else { 'webstar-analytics-td' }
            $group = $arguments[[array]::IndexOf($arguments, '--group-name') + 1]
            return (@{
                Name = 'daily'; GroupName = $group; Arn = 'schedule-arn'
                CreationDate = '2026-01-01'; LastModificationDate = '2026-01-01'
                ScheduleExpression = 'cron(0 8 * * ? *)'; ScheduleExpressionTimezone = 'America/New_York'
                State = 'DISABLED'; FlexibleTimeWindow = @{Mode = 'OFF'}
                Description = 'Preserve me'; ActionAfterCompletion = 'NONE'
                Target = @{
                    Arn = 'cluster-arn'; RoleArn = 'scheduler-role'; Input = '{"hello":"world"}'
                    RetryPolicy = @{MaximumRetryAttempts = 2}
                    EcsParameters = @{
                        LaunchType = 'FARGATE'; TaskDefinitionArn = "arn:aws:ecs:us-east-1:123456789012:task-definition/${family}:7"
                        NetworkConfiguration = @{awsvpcConfiguration = @{Subnets = @('subnet-1')}}
                    }
                }
            } | ConvertTo-Json -Depth 20)
        }
        'scheduler update-schedule' {
            $path = $arguments[[array]::IndexOf($arguments, '--cli-input-json') + 1].Substring(7)
            $global:deployTest_schedule = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
            $global:deployTest_updated = $true
            if ($global:deployTest_scenario -eq 'verification-failure') {
                $global:deployTest_schedule.Target.EcsParameters.TaskDefinitionArn = 'arn:old'
            }
            return '{}'
        }
        'events list-rules' {
            $rules = @()
            if ($global:deployTest_scenario -eq 'rule') {
                $rules += @{Name = 'daily-rule'; ScheduleExpression = 'rate(1 day)'}
            }
            return (@{Rules = $rules} | ConvertTo-Json -Depth 20)
        }
        'events describe-rule' { return '{"ScheduleExpression":"rate(1 day)"}' }
        'events list-targets-by-rule' {
            if ($global:deployTest_updated) { return (@{Targets = $global:deployTest_rule.Targets} | ConvertTo-Json -Depth 20) }
            return (@{Targets = @(@{
                Id = 'pipeline'; Arn = 'cluster-arn'; RoleArn = 'executor-role'
                Input = '{"containerOverrides":[]}'; RetryPolicy = @{MaximumRetryAttempts = 2}
                EcsParameters = @{
                    LaunchType = 'FARGATE'; TaskDefinitionArn = 'arn:aws:ecs:us-east-1:123456789012:task-definition/webstar-analytics-td:7'
                    NetworkConfiguration = @{awsvpcConfiguration = @{Subnets = @('subnet-1')}}
                }
            }, @{Id = 'unrelated'; Arn = 'lambda-arn'})} | ConvertTo-Json -Depth 20)
        }
        'events put-targets' {
            $path = $arguments[[array]::IndexOf($arguments, '--cli-input-json') + 1].Substring(7)
            $global:deployTest_rule = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
            if ($global:deployTest_scenario -eq 'rule-failure') {
                return '{"FailedEntryCount":1,"FailedEntries":[{"ErrorMessage":"denied"}]}'
            }
            $global:deployTest_updated = $true
            return '{"FailedEntryCount":0,"FailedEntries":[]}'
        }
        default { throw "Unexpected AWS operation: $operation" }
    }
}

function docker {
    $global:LASTEXITCODE = 0
    if ($args[0] -eq 'push' -and $global:deployTest_scenario -eq 'push-failure') {
        $global:LASTEXITCODE = 1
    }
    if ($args[0] -eq 'info' -and $global:deployTest_scenario -eq 'startup' -and -not $global:deployTest_started) {
        $global:LASTEXITCODE = 1
    }
}

function Start-Process {
    param($FilePath, $WindowStyle)
    Assert-True ($WindowStyle -eq 'Hidden') 'Docker startup must use a hidden window.'
    $global:deployTest_started = $true
}

foreach ($scenario in @('schedule', 'explicit-schedule', 'rule', 'explicit-rule', 'startup',
    'push-failure', 'verification-failure', 'ambiguous', 'missing', 'multiple', 'wrong-family', 'rule-failure')) {
    $global:deployTest_scenario = $scenario
    $global:deployTest_calls = [Collections.Generic.List[string]]::new()
    $global:deployTest_updated = $false
    $global:deployTest_started = $false
    $global:deployTest_registered = $null
    $global:deployTest_schedule = $null
    $global:deployTest_rule = $null
    $caught = $null
    try {
        if ($scenario -in @('explicit-schedule', 'wrong-family')) {
            & $deployScript -ScheduleName daily
        } elseif ($scenario -in @('explicit-rule', 'rule-failure')) {
            & $deployScript -RuleName daily-rule -TargetId pipeline
        } else {
            & $deployScript -DockerDesktopPath $PSCommandPath
        }
    } catch { $caught = $_ }
    if ($scenario -in @('push-failure', 'verification-failure', 'ambiguous', 'missing', 'multiple', 'wrong-family', 'rule-failure')) {
        Assert-True ($null -ne $caught) "$scenario should fail."
        if ($scenario -eq 'verification-failure') {
            Assert-True ($caught.ToString() -like '*verification failed*') 'Failed verification must be detected.'
        } elseif ($scenario -eq 'rule-failure') {
            Assert-True ($caught.ToString() -like '*Rule target update failed*') 'Partial AWS failure must be detected.'
        } else {
            $expected = switch ($scenario) {
                'push-failure' { '*Docker push failed*' }
                'ambiguous' { '*Specify -ContainerName*' }
                'multiple' { '*Multiple targets match*' }
                default { '*No matching scheduled ECS target*' }
            }
            Assert-True ($caught.ToString() -like $expected) "Unexpected failure: $caught"
            Assert-True (-not $global:deployTest_updated) 'Failed pre-deployment must not update AWS.'
            Assert-True ($null -eq $global:deployTest_registered) 'Failed pre-deployment must not register a revision.'
        }
    } else {
        if ($caught) { throw $caught }
        Assert-True $global:deployTest_updated 'Expected deployment update.'
        Assert-True ($global:deployTest_registered.containerDefinitions[0].image -like '*:deploy-*') 'New image missing.'
        Assert-True ($global:deployTest_registered.containerDefinitions[0].environment[0].value -eq 'yes') 'Environment changed.'
        Assert-True ($global:deployTest_registered.taskRoleArn -eq 'task-role') 'Task role changed.'
        Assert-True ($global:deployTest_registered.tags[0].key -eq 'project') 'Tags lost.'
        Assert-True (-not $global:deployTest_registered.PSObject.Properties['revision']) 'Response-only field retained.'
        if ($scenario -eq 'startup') { Assert-True $global:deployTest_started 'Docker was not started.' }
        if ($scenario -in @('schedule', 'explicit-schedule', 'startup')) {
            Assert-True ($global:deployTest_schedule.State -eq 'DISABLED') 'Schedule state changed.'
            Assert-True ($global:deployTest_schedule.ScheduleExpressionTimezone -eq 'America/New_York') 'Timezone changed.'
            Assert-True ($global:deployTest_schedule.Target.RetryPolicy.MaximumRetryAttempts -eq 2) 'Retry policy lost.'
            Assert-True ($global:deployTest_schedule.Target.EcsParameters.TaskDefinitionArn -eq 'arn:new') 'Revision not updated.'
            Assert-True (-not $global:deployTest_schedule.PSObject.Properties['CreationDate']) 'Read-only schedule field retained.'
            if ($scenario -eq 'schedule') {
                Assert-True ($global:deployTest_schedule.GroupName -eq 'custom') 'Discovered schedule group lost.'
            }
        } else {
            Assert-True ($global:deployTest_rule.Targets.Count -eq 1) 'Only the matching rule target should be submitted.'
            Assert-True ($global:deployTest_rule.Targets[0].Id -eq 'pipeline') 'Wrong rule target updated.'
            Assert-True ($global:deployTest_rule.Targets[0].EcsParameters.TaskDefinitionArn -eq 'arn:new') 'Rule revision not updated.'
            Assert-True ($global:deployTest_rule.Targets[0].RoleArn -eq 'executor-role') 'Executor role changed.'
            Assert-True ($global:deployTest_rule.Targets[0].Input -eq '{"containerOverrides":[]}') 'Rule input changed.'
            Assert-True ($global:deployTest_rule.Targets[0].EcsParameters.NetworkConfiguration.awsvpcConfiguration.Subnets[0] -eq 'subnet-1') 'Rule networking changed.'
        }
        if ($scenario -in @('explicit-schedule', 'explicit-rule')) {
            Assert-True (-not $global:deployTest_calls.Contains('scheduler list-schedules')) 'Explicit selection should skip discovery.'
            Assert-True (-not $global:deployTest_calls.Contains('events list-rules')) 'Explicit selection should skip discovery.'
        }
    }
    Write-Host "PASS: $scenario"
}
