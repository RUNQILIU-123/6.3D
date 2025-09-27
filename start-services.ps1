# PowerShell script to start all services for the taxi system
# Run this script from the project root directory

Write-Host "Starting Driver-less Taxi System Services..." -ForegroundColor Green

# Function to start a service in a new PowerShell window
function Start-Service {
    param(
        [string]$ServiceName,
        [string]$Path,
        [string]$Port
    )
    
    Write-Host "Starting $ServiceName on port $Port..." -ForegroundColor Yellow
    
    # Create a new PowerShell window for each service
    Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$Path'; Write-Host 'Starting $ServiceName...' -ForegroundColor Green; npm start"
    
    # Wait a bit for the service to start
    Start-Sleep -Seconds 3
}

# Check if we're in the correct directory
if (-not (Test-Path "microservices")) {
    Write-Host "Error: Please run this script from the project root directory" -ForegroundColor Red
    exit 1
}

# Start database services first
Write-Host "Starting database services..." -ForegroundColor Cyan
Start-Process powershell -ArgumentList "-NoExit", "-Command", "Write-Host 'Starting MongoDB, Redis, RabbitMQ...' -ForegroundColor Green; docker-compose up -d mongodb redis rabbitmq"

# Wait for databases to be ready
Write-Host "Waiting for databases to start..." -ForegroundColor Cyan
Start-Sleep -Seconds 10

# Start microservices
$currentDir = Get-Location

Start-Service "Vehicle Management Service" "$currentDir\microservices\vehicle-service" "3002"
Start-Service "Booking Service" "$currentDir\microservices\booking-service" "3004"
Start-Service "Notification Service" "$currentDir\microservices\notification-service" "3003"

# Wait a bit before starting data collection
Start-Sleep -Seconds 5

Start-Service "Data Collection Service" "$currentDir\data-collection" "3001"

# Wait a bit before starting Node-RED
Start-Sleep -Seconds 5

Start-Service "Node-RED Flow Processing" "$currentDir\node-red-flows" "1880"

Write-Host "All services are starting up!" -ForegroundColor Green
Write-Host "Please wait a few minutes for all services to fully initialize." -ForegroundColor Yellow
Write-Host ""
Write-Host "Service URLs:" -ForegroundColor Cyan
Write-Host "- Vehicle Management: http://localhost:3002/health" -ForegroundColor White
Write-Host "- Booking Service: http://localhost:3004/health" -ForegroundColor White
Write-Host "- Notification Service: http://localhost:3003/health" -ForegroundColor White
Write-Host "- Data Collection: http://localhost:3001/health" -ForegroundColor White
Write-Host "- Node-RED: http://localhost:1880" -ForegroundColor White
Write-Host "- RabbitMQ Management: http://localhost:15672 (admin/password123)" -ForegroundColor White

Write-Host ""
Write-Host "Press any key to continue..." -ForegroundColor Gray
$null = $Host.UI.RawUI.ReadKey("NoEcho,IncludeKeyDown")
