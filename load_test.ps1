# PowerShell 负载测试脚本

Write-Host "开始负载测试..." -ForegroundColor Green

# 测试车辆服务
Write-Host "测试车辆服务健康检查..." -ForegroundColor Yellow
for ($i = 1; $i -le 100; $i++) {
    try {
        $response = Invoke-WebRequest -Uri "http://localhost:3001/health" -UseBasicParsing -TimeoutSec 5
        if ($i % 20 -eq 0) {
            Write-Host "已发送 $i 个请求到车辆服务" -ForegroundColor Cyan
        }
    }
    catch {
        Write-Host "请求 $i 失败: $($_.Exception.Message)" -ForegroundColor Red
    }
}

Write-Host "测试预订服务..." -ForegroundColor Yellow
for ($i = 1; $i -le 50; $i++) {
    try {
        $response = Invoke-WebRequest -Uri "http://localhost:3002/health" -UseBasicParsing -TimeoutSec 5
        if ($i % 10 -eq 0) {
            Write-Host "已发送 $i 个请求到预订服务" -ForegroundColor Cyan
        }
    }
    catch {
        Write-Host "请求 $i 失败: $($_.Exception.Message)" -ForegroundColor Red
    }
}

Write-Host "测试通知服务..." -ForegroundColor Yellow
for ($i = 1; $i -le 30; $i++) {
    try {
        $response = Invoke-WebRequest -Uri "http://localhost:3003/health" -UseBasicParsing -TimeoutSec 5
        if ($i % 10 -eq 0) {
            Write-Host "已发送 $i 个请求到通知服务" -ForegroundColor Cyan
        }
    }
    catch {
        Write-Host "请求 $i 失败: $($_.Exception.Message)" -ForegroundColor Red
    }
}

Write-Host "负载测试完成！" -ForegroundColor Green
