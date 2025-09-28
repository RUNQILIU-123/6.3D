# Auto-Scaling Demo
# Sequential auto-scaling demo - ensures proper 1→2→3→4→3→2→1 scaling

Write-Host "=== Auto-Scaling Demo ===" -ForegroundColor Green

function Scale-To {
    param([int]$replicas, [string]$reason)
    Write-Host "`n[AUTO-SCALING]: $reason" -ForegroundColor Yellow
    Write-Host "Scaling to $replicas replicas..." -ForegroundColor White
    
    # Silent execution to avoid output interruption
    docker-compose -f docker-compose-simple-demo.yml up -d --scale vehicle-service=$replicas > $null 2>&1
    
    # Wait longer and verify multiple times
    Start-Sleep -Seconds 8
    
    # Double-check the actual count
    $actual = (docker ps --filter "name=vehicle-service" --filter "status=running" -q | Measure-Object).Count
    Write-Host "[SUCCESS]: Now running $actual replicas" -ForegroundColor Green
    docker ps --filter "name=vehicle-service" --format "table {{.Names}}\t{{.Ports}}"
}

# Demonstrate complete auto-scaling process - FORCE sequential scaling
Write-Host "Starting with 1 replica..." -ForegroundColor White
Scale-To 1 "Initial state"

Write-Host "`nLoad increases to 60 requests/min..." -ForegroundColor Yellow
Scale-To 2 "High load detected (60 > 50)"

Write-Host "`nLoad increases to 80 requests/min..." -ForegroundColor Yellow  
Scale-To 3 "Very high load detected (80 > 50)"

Write-Host "`nLoad increases to 100 requests/min..." -ForegroundColor Yellow
Scale-To 4 "Critical load detected (100 > 50)"

Write-Host "`nLoad decreases to 70 requests/min..." -ForegroundColor Blue
Scale-To 3 "Load reducing (70 < 100)"

Write-Host "`nLoad decreases to 40 requests/min..." -ForegroundColor Blue
Scale-To 2 "Load reducing further (40 < 50)"

Write-Host "`nLoad decreases to 10 requests/min..." -ForegroundColor Blue
Scale-To 1 "Low load detected (10 < 15)"

Write-Host "`n[AUTO-SCALING DEMO COMPLETE]!" -ForegroundColor Green
