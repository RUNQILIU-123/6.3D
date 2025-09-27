const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const winston = require('winston');
const amqp = require('amqplib');
const redis = require('redis');
const { Server } = require('socket.io');
const http = require('http');
const nodemailer = require('nodemailer');
require('dotenv').config();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

const PORT = process.env.PORT || 3003;

// Configure logger
const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new winston.transports.File({ filename: 'logs/notification-service.log' }),
    new winston.transports.Console()
  ]
});

// Middleware
app.use(helmet());
app.use(cors());
app.use(morgan('combined', { stream: { write: message => logger.info(message.trim()) } }));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// MongoDB connection
mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/taxi-fleet');

mongoose.connection.on('connected', () => {
  logger.info('Connected to MongoDB');
});

mongoose.connection.on('error', (err) => {
  logger.error('MongoDB connection error:', err);
});

// Redis connection
const redisClient = redis.createClient({
  url: process.env.REDIS_URL || 'redis://localhost:6379'
});

redisClient.on('connect', () => {
  logger.info('Connected to Redis');
});

redisClient.on('error', (err) => {
  logger.error('Redis connection error:', err);
});

redisClient.connect();

// Notification Schema
const notificationSchema = new mongoose.Schema({
  id: { type: String, required: true },
  userId: { type: String },
  type: { 
    type: String, 
    enum: ['booking_update', 'vehicle_alert', 'system_alert', 'promotion', 'maintenance'],
    required: true
  },
  severity: { 
    type: String, 
    enum: ['info', 'warning', 'critical'],
    default: 'info'
  },
  title: { type: String, required: true },
  message: { type: String, required: true },
  data: { type: mongoose.Schema.Types.Mixed }, // Additional data payload
  channels: [{ 
    type: String, 
    enum: ['push', 'email', 'sms', 'websocket'],
    default: ['websocket']
  }],
  status: { 
    type: String, 
    enum: ['pending', 'sent', 'delivered', 'failed'],
    default: 'pending'
  },
  sentAt: { type: Date },
  deliveredAt: { type: Date },
  readAt: { type: Date },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

// Indexes
notificationSchema.index({ id: 1 }, { unique: true });
notificationSchema.index({ userId: 1 });
notificationSchema.index({ type: 1 });
notificationSchema.index({ status: 1 });
notificationSchema.index({ createdAt: -1 });

// Update timestamp on save
notificationSchema.pre('save', function(next) {
  this.updatedAt = new Date();
  next();
});

const Notification = mongoose.model('Notification', notificationSchema);

// Email transporter setup
const emailTransporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'smtp.gmail.com',
  port: process.env.SMTP_PORT || 587,
  secure: false,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS
  }
});

// Message Queue setup
let channel;
const setupMessageQueue = async () => {
  try {
    const connection = await amqp.connect(process.env.RABBITMQ_URL || 'amqp://admin:admin@localhost:5672');
    channel = await connection.createChannel();
    
    // Declare exchanges and queues
    await channel.assertExchange('notification.events', 'topic', { durable: true });
    await channel.assertQueue('notifications.send', { durable: true });
    await channel.assertQueue('notifications.alerts', { durable: true });
    
    // Bind queues to exchange
    await channel.bindQueue('notifications.send', 'notification.events', 'notification.send');
    await channel.bindQueue('notifications.alerts', 'notification.events', 'notification.alert.*');
    
    // Start consuming messages
    await channel.consume('notifications.send', handleNotificationMessage);
    await channel.consume('notifications.alerts', handleAlertMessage);
    
    logger.info('Message queue setup completed');
  } catch (error) {
    logger.warn('Message queue setup failed, continuing without message queue:', error.message);
    channel = null;
  }
};

// Handle notification messages from queue
const handleNotificationMessage = async (msg) => {
  if (!msg) return;
  
  try {
    const notificationData = JSON.parse(msg.content.toString());
    await sendNotification(notificationData);
    channel.ack(msg);
  } catch (error) {
    logger.error('Error processing notification message:', error);
    channel.nack(msg, false, false);
  }
};

// Handle alert messages from queue
const handleAlertMessage = async (msg) => {
  if (!msg) return;
  
  try {
    const alertData = JSON.parse(msg.content.toString());
    await processAlert(alertData);
    channel.ack(msg);
  } catch (error) {
    logger.error('Error processing alert message:', error);
    channel.nack(msg, false, false);
  }
};

// Send notification through multiple channels
const sendNotification = async (notificationData) => {
  try {
    const notification = new Notification({
      id: `notif_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      ...notificationData,
      status: 'pending'
    });
    
    await notification.save();
    
    // Send through different channels
    for (const channel of notification.channels) {
      try {
        switch (channel) {
          case 'websocket':
            await sendWebSocketNotification(notification);
            break;
          case 'email':
            await sendEmailNotification(notification);
            break;
          case 'sms':
            await sendSMSNotification(notification);
            break;
          case 'push':
            await sendPushNotification(notification);
            break;
        }
        
        notification.status = 'sent';
        notification.sentAt = new Date();
      } catch (error) {
        logger.error(`Failed to send notification via ${channel}:`, error);
        notification.status = 'failed';
      }
    }
    
    await notification.save();
    logger.info(`Notification sent: ${notification.id}`);
  } catch (error) {
    logger.error('Error sending notification:', error);
  }
};

// Send WebSocket notification
const sendWebSocketNotification = async (notification) => {
  if (notification.userId) {
    // Send to specific user
    io.to(`user_${notification.userId}`).emit('notification', {
      id: notification.id,
      type: notification.type,
      severity: notification.severity,
      title: notification.title,
      message: notification.message,
      data: notification.data,
      timestamp: notification.createdAt
    });
  } else {
    // Broadcast to all connected clients
    io.emit('notification', {
      id: notification.id,
      type: notification.type,
      severity: notification.severity,
      title: notification.title,
      message: notification.message,
      data: notification.data,
      timestamp: notification.createdAt
    });
  }
};

// Send email notification
const sendEmailNotification = async (notification) => {
  if (!notification.userId) return; // Skip if no specific user
  
  const mailOptions = {
    from: process.env.SMTP_FROM || 'noreply@taxi-system.com',
    to: `${notification.userId}@example.com`, // In real implementation, get user email from user service
    subject: notification.title,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h2 style="color: #333;">${notification.title}</h2>
        <p style="color: #666; font-size: 16px;">${notification.message}</p>
        ${notification.data ? `
          <div style="background-color: #f5f5f5; padding: 15px; margin: 20px 0; border-radius: 5px;">
            <h3 style="margin-top: 0;">Additional Information</h3>
            <pre style="margin: 0;">${JSON.stringify(notification.data, null, 2)}</pre>
          </div>
        ` : ''}
        <p style="color: #999; font-size: 12px; margin-top: 30px;">
          This is an automated message from the Driver-less Taxi System.
        </p>
      </div>
    `
  };
  
  await emailTransporter.sendMail(mailOptions);
  logger.info(`Email notification sent for: ${notification.id}`);
};

// Send SMS notification
const sendSMSNotification = async (notification) => {
  // In real implementation, integrate with SMS service like Twilio
  logger.info(`SMS notification would be sent for: ${notification.id}`);
};

// Send push notification
const sendPushNotification = async (notification) => {
  // In real implementation, integrate with Firebase Cloud Messaging
  logger.info(`Push notification would be sent for: ${notification.id}`);
};

// Process alert from IoT system
const processAlert = async (alertData) => {
  try {
    const notification = {
      type: 'vehicle_alert',
      severity: alertData.severity || 'warning',
      title: `Vehicle Alert: ${alertData.type}`,
      message: alertData.message,
      data: alertData,
      channels: ['websocket', 'email'], // Send alerts to multiple channels
      userId: null // System-wide alert
    };
    
    await sendNotification(notification);
    logger.info(`Alert processed: ${alertData.type}`);
  } catch (error) {
    logger.error('Error processing alert:', error);
  }
};

// Socket.IO connection handling
io.on('connection', (socket) => {
  logger.info(`User connected: ${socket.id}`);
  
  // Join user-specific room
  socket.on('join_user_room', (userId) => {
    socket.join(`user_${userId}`);
    logger.info(`User ${userId} joined room: user_${userId}`);
  });
  
  // Leave user-specific room
  socket.on('leave_user_room', (userId) => {
    socket.leave(`user_${userId}`);
    logger.info(`User ${userId} left room: user_${userId}`);
  });
  
  // Handle notification read
  socket.on('notification_read', async (notificationId) => {
    try {
      await Notification.findOneAndUpdate(
        { id: notificationId },
        { readAt: new Date() }
      );
      logger.info(`Notification marked as read: ${notificationId}`);
    } catch (error) {
      logger.error('Error marking notification as read:', error);
    }
  });
  
  socket.on('disconnect', () => {
    logger.info(`User disconnected: ${socket.id}`);
  });
});

// API Routes

// Health check
app.get('/health', async (req, res) => {
  try {
    const dbStatus = mongoose.connection.readyState === 1 ? 'connected' : 'disconnected';
    const redisStatus = redisClient.isReady ? 'connected' : 'disconnected';
    const connectedClients = io.engine.clientsCount;
    
    res.json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      database: dbStatus,
      redis: redisStatus,
      messageQueue: channel ? 'connected' : 'disconnected',
      connectedClients
    });
  } catch (error) {
    res.status(500).json({ error: 'Health check failed' });
  }
});

// Send notification
app.post('/api/notifications', async (req, res) => {
  try {
    const notificationData = req.body;
    
    // Validate required fields
    if (!notificationData.title || !notificationData.message) {
      return res.status(400).json({ error: 'Title and message are required' });
    }
    
    // Set default channels if not provided
    if (!notificationData.channels) {
      notificationData.channels = ['websocket'];
    }
    
    // Publish to message queue for async processing
    if (channel) {
      channel.publish('notification.events', 'notification.send', Buffer.from(JSON.stringify(notificationData)));
      res.status(202).json({ message: 'Notification queued for sending' });
    } else {
      // Send directly if message queue is not available
      await sendNotification(notificationData);
      res.status(201).json({ message: 'Notification sent' });
    }
  } catch (error) {
    logger.error('Error creating notification:', error);
    res.status(500).json({ error: 'Failed to create notification' });
  }
});

// Get user notifications
app.get('/api/users/:userId/notifications', async (req, res) => {
  try {
    const { status, type, limit = 50, offset = 0 } = req.query;
    
    let query = { userId: req.params.userId };
    if (status) query.status = status;
    if (type) query.type = type;
    
    const notifications = await Notification.find(query)
      .limit(parseInt(limit))
      .skip(parseInt(offset))
      .sort({ createdAt: -1 });
    
    const total = await Notification.countDocuments(query);
    
    res.json({
      notifications,
      total,
      limit: parseInt(limit),
      offset: parseInt(offset)
    });
  } catch (error) {
    logger.error('Error fetching notifications:', error);
    res.status(500).json({ error: 'Failed to fetch notifications' });
  }
});

// Mark notification as read
app.put('/api/notifications/:id/read', async (req, res) => {
  try {
    const notification = await Notification.findOneAndUpdate(
      { id: req.params.id },
      { readAt: new Date() },
      { new: true }
    );
    
    if (!notification) {
      return res.status(404).json({ error: 'Notification not found' });
    }
    
    res.json(notification);
  } catch (error) {
    logger.error('Error marking notification as read:', error);
    res.status(500).json({ error: 'Failed to mark notification as read' });
  }
});

// Get notification statistics
app.get('/api/notifications/statistics', async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    
    let query = {};
    if (startDate && endDate) {
      query.createdAt = {
        $gte: new Date(startDate),
        $lte: new Date(endDate)
      };
    }
    
    const totalNotifications = await Notification.countDocuments(query);
    const sentNotifications = await Notification.countDocuments({ ...query, status: 'sent' });
    const failedNotifications = await Notification.countDocuments({ ...query, status: 'failed' });
    
    const typeStats = await Notification.aggregate([
      { $match: query },
      { $group: { _id: '$type', count: { $sum: 1 } } }
    ]);
    
    const severityStats = await Notification.aggregate([
      { $match: query },
      { $group: { _id: '$severity', count: { $sum: 1 } } }
    ]);
    
    const statistics = {
      totalNotifications,
      sentNotifications,
      failedNotifications,
      successRate: totalNotifications > 0 ? (sentNotifications / totalNotifications * 100).toFixed(2) : 0,
      typeBreakdown: typeStats,
      severityBreakdown: severityStats,
      timestamp: new Date().toISOString()
    };
    
    res.json(statistics);
  } catch (error) {
    logger.error('Error fetching notification statistics:', error);
    res.status(500).json({ error: 'Failed to fetch notification statistics' });
  }
});

// Error handling middleware
app.use((err, req, res, next) => {
  logger.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

// Start server
const startServer = async () => {
  try {
    await setupMessageQueue();
    
    server.listen(PORT, () => {
      logger.info(`Notification Service running on port ${PORT}`);
    });
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
};

startServer();

module.exports = app;
