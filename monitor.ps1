# PowerShell 监控脚本

Write-Host "开始监控系统状态..." -ForegroundColor Green

while ($true) {
    Clear-Host
    Write-Host "=== 出租车系统监控 ===" -ForegroundColor Green
    Write-Host "时间: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')" -ForegroundColor Gray
    
    # 检查Docker容器状态
    Write-Host "`n=== Docker容器状态 ===" -ForegroundColor Yellow
    $containers = docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"
    Write-Host $containers
    
    # 检查车辆服务容器数量
    $vehicleContainers = docker ps --filter "name=vehicle-service" --format "{{.Names}}"
    $vehicleCount = if ($vehicleContainers) { $vehicleContainers.Count } else { 0 }
    Write-Host "`n车辆服务实例数量: $vehicleCount" -ForegroundColor Cyan
    
    # 检查服务健康状态
    Write-Host "`n=== 服务健康检查 ===" -ForegroundColor Yellow
    
    # 车辆服务
    try {
        $response = Invoke-WebRequest -Uri "http://localhost:3001/health" -TimeoutSec 3 -UseBasicParsing
        Write-Host "车辆服务 (3001): 健康" -ForegroundColor Green
    }
    catch {
        Write-Host "车辆服务 (3001): 不健康" -ForegroundColor Red
    }
    
    # 预订服务
    try {
        $response = Invoke-WebRequest -Uri "http://localhost:3002/health" -TimeoutSec 3 -UseBasicParsing
        Write-Host "预订服务 (3002): 健康" -ForegroundColor Green
    }
    catch {
        Write-Host "预订服务 (3002): 不健康" -ForegroundColor Red
    }
    
    # 通知服务
    try {
        $response = Invoke-WebRequest -Uri "http://localhost:3003/health" -TimeoutSec 3 -UseBasicParsing
        Write-Host "通知服务 (3003): 健康" -ForegroundColor Green
    }
    catch {
        Write-Host "通知服务 (3003): 不健康" -ForegroundColor Red
    }
    
    # Node-RED
    try {
        $response = Invoke-WebRequest -Uri "http://localhost:1881" -TimeoutSec 3 -UseBasicParsing
        Write-Host "Node-RED (1881): 健康" -ForegroundColor Green
    }
    catch {
        Write-Host "Node-RED (1881): 不健康" -ForegroundColor Red
    }
    
    Write-Host "`n按 Ctrl+C 退出监控" -ForegroundColor Gray
    Start-Sleep -Seconds 10
}
