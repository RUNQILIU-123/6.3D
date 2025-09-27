# 解决方案设计

## 1. 系统架构概览

### 1.1 整体架构
```
┌─────────────────┐    ┌─────────────────┐    ┌─────────────────┐
│   IoT Sensors   │    │   Mobile Apps   │    │  Admin Portal   │
│   (Simulation)  │    │   (Passengers)  │    │   (Operators)   │
└─────────┬───────┘    └─────────┬───────┘    └─────────┬───────┘
          │                      │                      │
          │                      │                      │
┌─────────▼───────┐    ┌─────────▼───────┐    ┌─────────▼───────┐
│   Node-RED      │    │   API Gateway   │    │   Load Balancer │
│   Data Flow     │    │   (Kong/AWS)    │    │   (AWS ALB)     │
└─────────┬───────┘    └─────────┬───────┘    └─────────┬───────┘
          │                      │                      │
          │                      │                      │
┌─────────▼──────────────────────▼──────────────────────▼───────┐
│                    Microservices Layer                        │
├─────────────────┬─────────────────┬─────────────────┬─────────┤
│  Vehicle Mgmt   │  Booking Service│  Route Planning │ Payment │
│   Service       │                 │    Service      │ Service │
├─────────────────┼─────────────────┼─────────────────┼─────────┤
│  User Service   │  Notification   │  Analytics      │ Security│
│                 │   Service       │   Service       │ Service │
└─────────┬───────┴─────────────────┴─────────────────┴─────────┘
          │
          │
┌─────────▼───────┐    ┌─────────────────┐    ┌─────────────────┐
│   Message Queue │    │   Database      │    │     Cache       │
│   (RabbitMQ)    │    │  (MongoDB)      │    │    (Redis)      │
└─────────────────┘    └─────────────────┘    └─────────────────┘
```

### 1.2 技术栈选择
- **前端**: React.js (移动端), Vue.js (管理端)
- **后端**: Node.js + Express.js
- **数据库**: MongoDB (主数据库), Redis (缓存)
- **消息队列**: RabbitMQ
- **容器化**: Docker + Docker Compose
- **云平台**: AWS (EC2, ECS, RDS, ElastiCache, S3)
- **监控**: CloudWatch, Prometheus + Grafana

## 2. 微服务架构设计

### 2.1 服务拆分原则
- **单一职责**: 每个服务专注于特定业务功能
- **数据隔离**: 每个服务拥有独立的数据存储
- **接口标准化**: RESTful API设计
- **服务发现**: 使用Consul进行服务发现

### 2.2 核心微服务

#### 2.2.1 车辆管理服务 (Vehicle Management Service)
- **职责**: 车辆注册、状态监控、位置更新
- **数据库**: MongoDB (vehicles collection)
- **API端点**: 
  - `POST /vehicles` - 注册车辆
  - `GET /vehicles/:id` - 获取车辆信息
  - `PUT /vehicles/:id/status` - 更新车辆状态
  - `GET /vehicles/location/:id` - 获取车辆位置

#### 2.2.2 预订服务 (Booking Service)
- **职责**: 乘客叫车、预订管理、分配车辆
- **数据库**: MongoDB (bookings collection)
- **API端点**:
  - `POST /bookings` - 创建预订
  - `GET /bookings/:id` - 获取预订详情
  - `PUT /bookings/:id/status` - 更新预订状态
  - `DELETE /bookings/:id` - 取消预订

#### 2.2.3 路线规划服务 (Route Planning Service)
- **职责**: 路径计算、交通优化、ETA估算
- **数据库**: Redis (路线缓存)
- **API端点**:
  - `POST /routes/calculate` - 计算路线
  - `GET /routes/eta/:id` - 获取预计到达时间
  - `PUT /routes/optimize` - 路线优化

#### 2.2.4 用户服务 (User Service)
- **职责**: 用户认证、个人信息管理
- **数据库**: MongoDB (users collection)
- **API端点**:
  - `POST /users/register` - 用户注册
  - `POST /users/login` - 用户登录
  - `GET /users/:id` - 获取用户信息
  - `PUT /users/:id` - 更新用户信息

## 3. 数据流设计

### 3.1 IoT数据流
```
IoT Sensors → Node-RED → Message Queue → Microservices → Database
```

### 3.2 用户请求流
```
Mobile App → API Gateway → Load Balancer → Microservices → Response
```

### 3.3 事件驱动架构
- **事件类型**: 车辆状态变更、预订创建、支付完成
- **事件总线**: RabbitMQ
- **事件处理**: 异步处理，提升系统响应性

## 4. 可扩展性设计

### 4.1 水平扩展策略
- **无状态服务**: 所有微服务设计为无状态
- **负载均衡**: 使用AWS Application Load Balancer
- **数据库分片**: MongoDB分片集群
- **缓存分层**: Redis集群 + CDN

### 4.2 自动扩展配置
- **CPU阈值**: 70% CPU使用率触发扩展
- **内存阈值**: 80% 内存使用率触发扩展
- **请求量阈值**: 1000 req/s 触发扩展
- **扩展策略**: 最小2实例，最大20实例

### 4.3 容错设计
- **断路器模式**: 防止级联故障
- **重试机制**: 指数退避重试
- **熔断器**: 服务降级策略
- **健康检查**: 定期服务健康检查

## 5. 安全设计

### 5.1 认证授权
- **JWT Token**: 无状态认证
- **OAuth 2.0**: 第三方登录
- **RBAC**: 基于角色的访问控制
- **API密钥**: 服务间通信认证

### 5.2 数据安全
- **传输加密**: HTTPS/TLS 1.3
- **存储加密**: AES-256加密
- **敏感数据**: 数据脱敏处理
- **备份加密**: 定期加密备份

### 5.3 网络安全
- **VPC**: 私有网络隔离
- **安全组**: 端口访问控制
- **WAF**: Web应用防火墙
- **DDoS防护**: AWS Shield
