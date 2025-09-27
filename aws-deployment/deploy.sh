#!/bin/bash

# AWS Deployment Script for Driver-less Taxi System
# This script deploys the entire system to AWS with auto-scaling capabilities

set -e

# Configuration
AWS_REGION="us-east-1"
ENVIRONMENT="production"
PROJECT_NAME="taxi-system"
ECR_REGISTRY=""

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Logging functions
log_info() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

log_success() {
    echo -e "${GREEN}[SUCCESS]${NC} $1"
}

log_warning() {
    echo -e "${YELLOW}[WARNING]${NC} $1"
}

log_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

# Check prerequisites
check_prerequisites() {
    log_info "Checking prerequisites..."
    
    # Check AWS CLI
    if ! command -v aws &> /dev/null; then
        log_error "AWS CLI is not installed. Please install it first."
        exit 1
    fi
    
    # Check Docker
    if ! command -v docker &> /dev/null; then
        log_error "Docker is not installed. Please install it first."
        exit 1
    fi
    
    # Check Terraform
    if ! command -v terraform &> /dev/null; then
        log_error "Terraform is not installed. Please install it first."
        exit 1
    fi
    
    # Check AWS credentials
    if ! aws sts get-caller-identity &> /dev/null; then
        log_error "AWS credentials not configured. Please run 'aws configure' first."
        exit 1
    fi
    
    log_success "All prerequisites are met"
}

# Get AWS account ID
get_aws_account_id() {
    log_info "Getting AWS account ID..."
    ECR_REGISTRY=$(aws sts get-caller-identity --query Account --output text).dkr.ecr.${AWS_REGION}.amazonaws.com
    log_success "AWS Account ID: $(aws sts get-caller-identity --query Account --output text)"
}

# Create ECR repositories
create_ecr_repositories() {
    log_info "Creating ECR repositories..."
    
    local services=("vehicle-service" "booking-service" "notification-service" "data-collection" "node-red")
    
    for service in "${services[@]}"; do
        log_info "Creating ECR repository for ${service}..."
        
        if ! aws ecr describe-repositories --repository-names taxi-${service} --region ${AWS_REGION} &> /dev/null; then
            aws ecr create-repository --repository-name taxi-${service} --region ${AWS_REGION} --image-scanning-configuration scanOnPush=true
            log_success "Created ECR repository: taxi-${service}"
        else
            log_warning "ECR repository taxi-${service} already exists"
        fi
    done
}

# Build and push Docker images
build_and_push_images() {
    log_info "Building and pushing Docker images..."
    
    # Login to ECR
    aws ecr get-login-password --region ${AWS_REGION} | docker login --username AWS --password-stdin ${ECR_REGISTRY}
    
    local services=("vehicle-service" "booking-service" "notification-service" "data-collection")
    
    for service in "${services[@]}"; do
        log_info "Building and pushing ${service}..."
        
        # Build image - handle different paths for different services
        if [ "${service}" = "data-collection" ]; then
            docker build -t taxi-${service}:latest ./${service}/
        else
            docker build -t taxi-${service}:latest ./microservices/${service}/
        fi
        
        # Tag for ECR
        docker tag taxi-${service}:latest ${ECR_REGISTRY}/taxi-${service}:latest
        
        # Push to ECR
        docker push ${ECR_REGISTRY}/taxi-${service}:latest
        
        log_success "Pushed taxi-${service}:latest to ECR"
    done
    
    # Build and push Node-RED
    log_info "Building and pushing Node-RED..."
    docker build -t taxi-node-red:latest ./node-red-flows/
    docker tag taxi-node-red:latest ${ECR_REGISTRY}/taxi-node-red:latest
    docker push ${ECR_REGISTRY}/taxi-node-red:latest
    log_success "Pushed taxi-node-red:latest to ECR"
}

# Deploy infrastructure with Terraform
deploy_infrastructure() {
    log_info "Deploying infrastructure with Terraform..."
    
    cd aws-deployment/terraform
    
    # Initialize Terraform
    terraform init
    
    # Plan deployment
    terraform plan -var="aws_region=${AWS_REGION}" -var="environment=${ENVIRONMENT}" -out=tfplan
    
    # Apply deployment
    terraform apply tfplan
    
    cd ../..
    log_success "Infrastructure deployed successfully"
}

# Deploy application services
deploy_services() {
    log_info "Deploying application services..."
    
    # Update ECS service with new image
    local cluster_name="${ENVIRONMENT}-cluster"
    local service_name="${ENVIRONMENT}-service"
    
    # Force new deployment
    aws ecs update-service --cluster ${cluster_name} --service ${service_name} --force-new-deployment --region ${AWS_REGION}
    
    log_success "Application services deployed successfully"
}

# Run scalability tests
run_scalability_tests() {
    log_info "Running scalability tests..."
    
    # Get load balancer DNS name
    local alb_dns=$(terraform -chdir=aws-deployment/terraform output -raw alb_dns_name)
    
    log_info "Load balancer DNS: ${alb_dns}"
    
    # Install Apache Bench if not available
    if ! command -v ab &> /dev/null; then
        log_warning "Apache Bench not found. Installing..."
        if [[ "$OSTYPE" == "darwin"* ]]; then
            brew install httpd
        elif [[ "$OSTYPE" == "linux-gnu"* ]]; then
            sudo apt-get update && sudo apt-get install -y apache2-utils
        fi
    fi
    
    # Run load test
    log_info "Running load test (1000 requests, 10 concurrent users)..."
    ab -n 1000 -c 10 http://${alb_dns}/health
    
    log_success "Scalability tests completed"
}

# Monitor deployment
monitor_deployment() {
    log_info "Monitoring deployment..."
    
    local cluster_name="${ENVIRONMENT}-cluster"
    local service_name="${ENVIRONMENT}-service"
    
    # Wait for service to be stable
    log_info "Waiting for service to be stable..."
    aws ecs wait services-stable --cluster ${cluster_name} --services ${service_name} --region ${AWS_REGION}
    
    # Get service status
    local service_status=$(aws ecs describe-services --cluster ${cluster_name} --services ${service_name} --region ${AWS_REGION} --query 'services[0].status' --output text)
    local running_count=$(aws ecs describe-services --cluster ${cluster_name} --services ${service_name} --region ${AWS_REGION} --query 'services[0].runningCount' --output text)
    local desired_count=$(aws ecs describe-services --cluster ${cluster_name} --services ${service_name} --region ${AWS_REGION} --query 'services[0].desiredCount' --output text)
    
    log_info "Service Status: ${service_status}"
    log_info "Running Tasks: ${running_count}/${desired_count}"
    
    if [ "${service_status}" = "ACTIVE" ] && [ "${running_count}" = "${desired_count}" ]; then
        log_success "Deployment is healthy"
    else
        log_error "Deployment is not healthy"
        exit 1
    fi
}

# Generate deployment report
generate_report() {
    log_info "Generating deployment report..."
    
    local alb_dns=$(terraform -chdir=aws-deployment/terraform output -raw alb_dns_name 2>/dev/null || echo "N/A")
    local vpc_id=$(terraform -chdir=aws-deployment/terraform output -raw vpc_id 2>/dev/null || echo "N/A")
    local ecs_cluster=$(terraform -chdir=aws-deployment/terraform output -raw ecs_cluster_name 2>/dev/null || echo "N/A")
    
    cat > deployment-report.md << EOF
# Deployment Report - Driver-less Taxi System

## Deployment Information
- **Environment**: ${ENVIRONMENT}
- **AWS Region**: ${AWS_REGION}
- **Deployment Time**: $(date)
- **AWS Account ID**: $(aws sts get-caller-identity --query Account --output text)

## Infrastructure
- **VPC ID**: ${vpc_id}
- **ECS Cluster**: ${ecs_cluster}
- **Load Balancer**: ${alb_dns}

## Services Deployed
- Vehicle Management Service
- Booking Service  
- Notification Service
- Data Collection Service
- Node-RED Flow Processing

## Auto-scaling Configuration
- **Min Capacity**: 2 tasks
- **Max Capacity**: 10 tasks
- **CPU Target**: 70%
- **Memory Target**: 80%

## Database Services
- DocumentDB (MongoDB-compatible)
- ElastiCache Redis
- Amazon MQ (RabbitMQ)

## Monitoring
- CloudWatch Logs
- ECS Service Discovery
- Auto Scaling Policies

## Access URLs
- Load Balancer: http://${alb_dns}
- Health Check: http://${alb_dns}/health

## Evidence Screenshots Required
1. ECS Service running status
2. Auto Scaling configuration
3. Load balancer health checks
4. CloudWatch metrics showing scaling events
5. Application logs showing successful startup

EOF

    log_success "Deployment report generated: deployment-report.md"
}

# Main deployment function
main() {
    log_info "Starting deployment of Driver-less Taxi System to AWS..."
    
    check_prerequisites
    get_aws_account_id
    create_ecr_repositories
    build_and_push_images
    deploy_infrastructure
    deploy_services
    monitor_deployment
    run_scalability_tests
    generate_report
    
    log_success "Deployment completed successfully!"
    log_info "Please review the deployment-report.md file for details and required screenshots."
}

# Run main function
main "$@"
