# PowerShell 自动扩展脚本

Write-Host "开始自动扩展监控..." -ForegroundColor Green

while ($true) {
    # 检查当前运行的车辆服务容器数量
    $vehicleContainers = docker ps --filter "name=vehicle-service" --format "table {{.Names}}" | Select-String "vehicle-service"
    $containerCount = $vehicleContainers.Count
    
    Write-Host "当前车辆服务容器数量: $containerCount" -ForegroundColor Yellow
    
    # 模拟负载检查（这里使用简单的端口检查）
    try {
        $response = Invoke-WebRequest -Uri "http://localhost:3001/health" -TimeoutSec 5 -UseBasicParsing
        $isHealthy = $response.StatusCode -eq 200
    }
    catch {
        $isHealthy = $false
    }
    
    Write-Host "服务健康状态: $isHealthy" -ForegroundColor Cyan
    
    # 简单的扩展逻辑：如果服务不健康或容器数量少于2，增加实例
    if (-not $isHealthy -or $containerCount -lt 2) {
        Write-Host "检测到需要扩展，增加实例..." -ForegroundColor Red
        docker-compose -f docker-compose-scaling.yml up -d --scale vehicle-service=3
    }
    elseif ($containerCount -gt 3) {
        Write-Host "检测到需要缩减，减少实例..." -ForegroundColor Blue
        docker-compose -f docker-compose-scaling.yml up -d --scale vehicle-service=2
    }
    
    # 显示当前容器状态
    Write-Host "当前运行容器:" -ForegroundColor Magenta
    docker ps --filter "name=vehicle-service" --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"
    
    Write-Host "等待30秒..." -ForegroundColor Gray
    Start-Sleep -Seconds 30
}
