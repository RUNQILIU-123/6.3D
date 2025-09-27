const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const winston = require('winston');
const amqp = require('amqplib');
const redis = require('redis');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3002;

// Configure logger
const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new winston.transports.File({ filename: 'logs/vehicle-service.log' }),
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

// Vehicle Schema
const vehicleSchema = new mongoose.Schema({
  id: { type: String, required: true },
  licensePlate: { type: String, required: true },
  status: { 
    type: String, 
    enum: ['available', 'busy', 'charging', 'maintenance', 'offline'],
    default: 'available'
  },
  location: {
    latitude: { type: Number, required: true },
    longitude: { type: Number, required: true },
    timestamp: { type: Date, default: Date.now }
  },
  battery: { type: Number, min: 0, max: 100, default: 100 },
  speed: { type: Number, min: 0, max: 120, default: 0 },
  passengerCount: { type: Number, min: 0, max: 4, default: 0 },
  temperature: { type: Number, default: 20 },
  engineStatus: { 
    type: String, 
    enum: ['running', 'stopped', 'error'],
    default: 'running'
  },
  doorsLocked: { type: Boolean, default: true },
  gpsSignal: { 
    type: String, 
    enum: ['strong', 'weak', 'lost'],
    default: 'strong'
  },
  lastMaintenance: { type: Date, default: Date.now },
  totalDistance: { type: Number, default: 0 },
  fuelEfficiency: { type: Number, default: 10 },
  alerts: [{
    type: { type: String, required: true },
    severity: { 
      type: String, 
      enum: ['info', 'warning', 'critical'],
      default: 'info'
    },
    message: { type: String, required: true },
    timestamp: { type: Date, default: Date.now }
  }],
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

// Indexes
vehicleSchema.index({ id: 1 }, { unique: true });
vehicleSchema.index({ licensePlate: 1 }, { unique: true });
vehicleSchema.index({ status: 1 });
vehicleSchema.index({ 'location.latitude': 1, 'location.longitude': 1 });

// Update timestamp on save
vehicleSchema.pre('save', function(next) {
  this.updatedAt = new Date();
  next();
});

const Vehicle = mongoose.model('Vehicle', vehicleSchema);

// Message Queue setup
let channel;
const setupMessageQueue = async () => {
  try {
    const connection = await amqp.connect(process.env.RABBITMQ_URL || 'amqp://admin:admin@localhost:5672');
    channel = await connection.createChannel();
    
    // Declare exchanges and queues
    await channel.assertExchange('vehicle.events', 'topic', { durable: true });
    await channel.assertQueue('vehicle.status.updates', { durable: true });
    await channel.assertQueue('vehicle.location.updates', { durable: true });
    await channel.assertQueue('vehicle.alerts', { durable: true });
    
    // Bind queues to exchange
    await channel.bindQueue('vehicle.status.updates', 'vehicle.events', 'vehicle.status.*');
    await channel.bindQueue('vehicle.location.updates', 'vehicle.events', 'vehicle.location.*');
    await channel.bindQueue('vehicle.alerts', 'vehicle.events', 'vehicle.alert.*');
    
    logger.info('Message queue setup completed');
  } catch (error) {
    logger.warn('Message queue setup failed, continuing without message queue:', error.message);
    channel = null;
  }
};

// API Routes

// Health check
app.get('/health', async (req, res) => {
  try {
    const dbStatus = mongoose.connection.readyState === 1 ? 'connected' : 'disconnected';
    const redisStatus = redisClient.isReady ? 'connected' : 'disconnected';
    
    res.json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      database: dbStatus,
      redis: redisStatus,
      messageQueue: channel ? 'connected' : 'disconnected'
    });
  } catch (error) {
    res.status(500).json({ error: 'Health check failed' });
  }
});

// Get all vehicles
app.get('/api/vehicles', async (req, res) => {
  try {
    const { status, limit = 100, offset = 0 } = req.query;
    
    let query = {};
    if (status) {
      query.status = status;
    }
    
    const vehicles = await Vehicle.find(query)
      .limit(parseInt(limit))
      .skip(parseInt(offset))
      .sort({ updatedAt: -1 });
    
    const total = await Vehicle.countDocuments(query);
    
    res.json({
      vehicles,
      total,
      limit: parseInt(limit),
      offset: parseInt(offset)
    });
  } catch (error) {
    logger.error('Error fetching vehicles:', error);
    res.status(500).json({ error: 'Failed to fetch vehicles' });
  }
});

// Get vehicle by ID
app.get('/api/vehicles/:id', async (req, res) => {
  try {
    const vehicle = await Vehicle.findOne({ id: req.params.id });
    
    if (!vehicle) {
      return res.status(404).json({ error: 'Vehicle not found' });
    }
    
    res.json(vehicle);
  } catch (error) {
    logger.error('Error fetching vehicle:', error);
    res.status(500).json({ error: 'Failed to fetch vehicle' });
  }
});

// Create new vehicle
app.post('/api/vehicles', async (req, res) => {
  try {
    const vehicleData = req.body;
    
    // Validate required fields
    if (!vehicleData.id || !vehicleData.licensePlate) {
      return res.status(400).json({ error: 'Vehicle ID and license plate are required' });
    }
    
    // Check if vehicle already exists
    const existingVehicle = await Vehicle.findOne({ 
      $or: [
        { id: vehicleData.id },
        { licensePlate: vehicleData.licensePlate }
      ]
    });
    
    if (existingVehicle) {
      return res.status(409).json({ error: 'Vehicle already exists' });
    }
    
    const vehicle = new Vehicle(vehicleData);
    await vehicle.save();
    
    // Publish vehicle creation event
    if (channel) {
      channel.publish('vehicle.events', 'vehicle.created', Buffer.from(JSON.stringify({
        vehicleId: vehicle.id,
        licensePlate: vehicle.licensePlate,
        timestamp: new Date().toISOString()
      })));
    }
    
    // Cache vehicle data
    await redisClient.setEx(`vehicle:${vehicle.id}`, 3600, JSON.stringify(vehicle));
    
    logger.info(`Vehicle created: ${vehicle.id}`);
    res.status(201).json(vehicle);
  } catch (error) {
    logger.error('Error creating vehicle:', error);
    res.status(500).json({ error: 'Failed to create vehicle' });
  }
});

// Update vehicle status
app.put('/api/vehicles/:id/status', async (req, res) => {
  try {
    const { status } = req.body;
    
    if (!status) {
      return res.status(400).json({ error: 'Status is required' });
    }
    
    const vehicle = await Vehicle.findOneAndUpdate(
      { id: req.params.id },
      { 
        status,
        updatedAt: new Date()
      },
      { new: true }
    );
    
    if (!vehicle) {
      return res.status(404).json({ error: 'Vehicle not found' });
    }
    
    // Publish status update event
    if (channel) {
      channel.publish('vehicle.events', 'vehicle.status.updated', Buffer.from(JSON.stringify({
        vehicleId: vehicle.id,
        status: vehicle.status,
        timestamp: new Date().toISOString()
      })));
    }
    
    // Update cache
    await redisClient.setEx(`vehicle:${vehicle.id}`, 3600, JSON.stringify(vehicle));
    
    logger.info(`Vehicle status updated: ${vehicle.id} -> ${status}`);
    res.json(vehicle);
  } catch (error) {
    logger.error('Error updating vehicle status:', error);
    res.status(500).json({ error: 'Failed to update vehicle status' });
  }
});

// Update vehicle location
app.put('/api/vehicles/:id/location', async (req, res) => {
  try {
    const { latitude, longitude } = req.body;
    
    if (!latitude || !longitude) {
      return res.status(400).json({ error: 'Latitude and longitude are required' });
    }
    
    const vehicle = await Vehicle.findOneAndUpdate(
      { id: req.params.id },
      { 
        'location.latitude': latitude,
        'location.longitude': longitude,
        'location.timestamp': new Date(),
        updatedAt: new Date()
      },
      { new: true }
    );
    
    if (!vehicle) {
      return res.status(404).json({ error: 'Vehicle not found' });
    }
    
    // Publish location update event
    if (channel) {
      channel.publish('vehicle.events', 'vehicle.location.updated', Buffer.from(JSON.stringify({
        vehicleId: vehicle.id,
        location: vehicle.location,
        timestamp: new Date().toISOString()
      })));
    }
    
    // Update cache
    await redisClient.setEx(`vehicle:${vehicle.id}`, 3600, JSON.stringify(vehicle));
    
    logger.info(`Vehicle location updated: ${vehicle.id}`);
    res.json(vehicle);
  } catch (error) {
    logger.error('Error updating vehicle location:', error);
    res.status(500).json({ error: 'Failed to update vehicle location' });
  }
});

// Save fleet data from Node-RED
app.post('/api/fleet-data', async (req, res) => {
  try {
    const { timestamp, fleet, statistics } = req.body;
    
    if (!fleet || !Array.isArray(fleet)) {
      return res.status(400).json({ error: 'Fleet data is required' });
    }
    
    // Bulk update vehicles
    const bulkOps = fleet.map(vehicleData => ({
      updateOne: {
        filter: { id: vehicleData.id },
        update: {
          $set: {
            status: vehicleData.status,
            location: vehicleData.location,
            battery: vehicleData.battery,
            speed: vehicleData.speed,
            passengerCount: vehicleData.passengerCount,
            temperature: vehicleData.temperature,
            engineStatus: vehicleData.engineStatus,
            doorsLocked: vehicleData.doorsLocked,
            gpsSignal: vehicleData.gpsSignal,
            totalDistance: vehicleData.totalDistance,
            fuelEfficiency: vehicleData.fuelEfficiency,
            alerts: vehicleData.alerts || [],
            updatedAt: new Date()
          }
        },
        upsert: true
      }
    }));
    
    await Vehicle.bulkWrite(bulkOps);
    
    // Cache fleet statistics
    await redisClient.setEx('fleet:statistics', 300, JSON.stringify(statistics));
    
    logger.info(`Fleet data saved: ${fleet.length} vehicles`);
    res.status(201).json({ message: 'Fleet data saved successfully' });
  } catch (error) {
    logger.error('Error saving fleet data:', error);
    res.status(500).json({ error: 'Failed to save fleet data' });
  }
});

// Get fleet statistics
app.get('/api/fleet/statistics', async (req, res) => {
  try {
    // Try to get from cache first
    const cachedStats = await redisClient.get('fleet:statistics');
    if (cachedStats) {
      return res.json(JSON.parse(cachedStats));
    }
    
    // Calculate statistics from database
    const totalVehicles = await Vehicle.countDocuments();
    const availableVehicles = await Vehicle.countDocuments({ status: 'available' });
    const busyVehicles = await Vehicle.countDocuments({ status: 'busy' });
    const chargingVehicles = await Vehicle.countDocuments({ status: 'charging' });
    const maintenanceVehicles = await Vehicle.countDocuments({ status: 'maintenance' });
    
    const avgBattery = await Vehicle.aggregate([
      { $group: { _id: null, avgBattery: { $avg: '$battery' } } }
    ]);
    
    const avgSpeed = await Vehicle.aggregate([
      { $group: { _id: null, avgSpeed: { $avg: '$speed' } } }
    ]);
    
    const statistics = {
      totalVehicles,
      availableVehicles,
      busyVehicles,
      chargingVehicles,
      maintenanceVehicles,
      averageBattery: avgBattery[0]?.avgBattery || 0,
      averageSpeed: avgSpeed[0]?.avgSpeed || 0,
      timestamp: new Date().toISOString()
    };
    
    // Cache for 5 minutes
    await redisClient.setEx('fleet:statistics', 300, JSON.stringify(statistics));
    
    res.json(statistics);
  } catch (error) {
    logger.error('Error fetching fleet statistics:', error);
    res.status(500).json({ error: 'Failed to fetch fleet statistics' });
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
    
    app.listen(PORT, () => {
      logger.info(`Vehicle Management Service running on port ${PORT}`);
    });
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
};

startServer();

module.exports = app;
