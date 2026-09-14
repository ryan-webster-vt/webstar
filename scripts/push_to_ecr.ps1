[CmdletBinding()]
param(
    [string]$Repository = $(if ($env:ECR_REPOSITORY) { $env:ECR_REPOSITORY } else { "webstar-analytics" }),
    [string]$Region = $(if ($env:AWS_REGION) { $env:AWS_REGION } else { "us-east-1" }),
    [string]$Profile = $env:AWS_PROFILE,
    [string]$Tag = "",
    [switch]$PushLatest,
    [switch]$PassThru
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

if (-not (Get-Command aws -ErrorAction SilentlyContinue)) {
    throw "AWS CLI was not found on PATH. Install it before running this script."
}
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw "Docker was not found on PATH. Start Docker Desktop and try again."
}

if ([string]::IsNullOrWhiteSpace($Tag)) {
    $Tag = (git rev-parse --short HEAD 2>$null)
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($Tag)) {
        $Tag = Get-Date -Format "yyyyMMdd-HHmmss"
    } elseif (-not [string]::IsNullOrWhiteSpace((git status --porcelain))) {
        $Tag = "$Tag-dirty-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
    }
}

$awsArgs = @()
if (-not [string]::IsNullOrWhiteSpace($Profile)) {
    $awsArgs += @("--profile", $Profile)
}

$accountId = (& aws @awsArgs sts get-caller-identity --query Account --output text)
if ($LASTEXITCODE -ne 0) {
    throw "AWS credentials could not be verified. Configure AWS CLI credentials first."
}

$registry = "$accountId.dkr.ecr.$Region.amazonaws.com"
$image = "$registry/$Repository"
$versionedImage = "$image`:$Tag"

Write-Host "Ensuring ECR repository exists: $Repository"
& aws @awsArgs ecr describe-repositories --repository-names $Repository --region $Region *> $null
if ($LASTEXITCODE -ne 0) {
    & aws @awsArgs ecr create-repository --repository-name $Repository --region $Region | Out-Host
    if ($LASTEXITCODE -ne 0) {
        throw "Could not create ECR repository $Repository."
    }
}

Write-Host "Logging Docker into $registry"
$password = & aws @awsArgs ecr get-login-password --region $Region
if ($LASTEXITCODE -ne 0) {
    throw "Could not retrieve the ECR login password."
}
$password | docker login --username AWS --password-stdin $registry | Out-Host
$password = $null
if ($LASTEXITCODE -ne 0) {
    throw "Docker login to ECR failed."
}

Write-Host "Building $versionedImage for linux/amd64"
docker build --platform linux/amd64 --tag $versionedImage . | Out-Host
if ($LASTEXITCODE -ne 0) {
    throw "Docker build failed."
}

Write-Host "Pushing $versionedImage"
docker push $versionedImage | Out-Host
if ($LASTEXITCODE -ne 0) {
    throw "Docker push failed."
}

if ($PushLatest) {
    $latestImage = "$image`:latest"
    Write-Host "Tagging and pushing $latestImage"
    docker tag $versionedImage $latestImage | Out-Host
    if ($LASTEXITCODE -ne 0) {
        throw "Tagging the latest image failed."
    }
    docker push $latestImage | Out-Host
    if ($LASTEXITCODE -ne 0) {
        throw "Pushing the latest tag failed."
    }
}

Write-Host "Uploaded image: $versionedImage"
if ($PassThru) {
    $versionedImage
}
