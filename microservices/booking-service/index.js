const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const winston = require('winston');
const amqp = require('amqplib');
const redis = require('redis');
const axios = require('axios');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3004;

// Configure logger
const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new winston.transports.File({ filename: 'logs/booking-service.log' }),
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

// Booking Schema
const bookingSchema = new mongoose.Schema({
  id: { type: String, required: true },
  userId: { type: String, required: true },
  vehicleId: { type: String },
  pickupLocation: {
    latitude: { type: Number, required: true },
    longitude: { type: Number, required: true },
    address: { type: String },
    timestamp: { type: Date, default: Date.now }
  },
  dropoffLocation: {
    latitude: { type: Number, required: true },
    longitude: { type: Number, required: true },
    address: { type: String },
    timestamp: { type: Date }
  },
  status: { 
    type: String, 
    enum: ['pending', 'confirmed', 'assigned', 'picked_up', 'in_progress', 'completed', 'cancelled'],
    default: 'pending'
  },
  requestedTime: { type: Date, required: true },
  estimatedArrival: { type: Date },
  actualPickupTime: { type: Date },
  actualDropoffTime: { type: Date },
  estimatedDuration: { type: Number }, // in minutes
  actualDuration: { type: Number }, // in minutes
  estimatedDistance: { type: Number }, // in kilometers
  actualDistance: { type: Number }, // in kilometers
  estimatedFare: { type: Number },
  actualFare: { type: Number },
  paymentStatus: { 
    type: String, 
    enum: ['pending', 'paid', 'failed', 'refunded'],
    default: 'pending'
  },
  paymentMethod: { type: String },
  passengerCount: { type: Number, min: 1, max: 4, default: 1 },
  specialRequests: { type: String },
  rating: { type: Number, min: 1, max: 5 },
  feedback: { type: String },
  cancellationReason: { type: String },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

// Indexes
bookingSchema.index({ id: 1 }, { unique: true });
bookingSchema.index({ userId: 1 });
bookingSchema.index({ vehicleId: 1 });
bookingSchema.index({ status: 1 });
bookingSchema.index({ requestedTime: 1 });
bookingSchema.index({ createdAt: -1 });

// Update timestamp on save
bookingSchema.pre('save', function(next) {
  this.updatedAt = new Date();
  next();
});

const Booking = mongoose.model('Booking', bookingSchema);

// Message Queue setup
let channel;
const setupMessageQueue = async () => {
  try {
    const connection = await amqp.connect(process.env.RABBITMQ_URL || 'amqp://admin:admin@localhost:5672');
    channel = await connection.createChannel();
    
    // Declare exchanges and queues
    await channel.assertExchange('booking.events', 'topic', { durable: true });
    await channel.assertQueue('booking.created', { durable: true });
    await channel.assertQueue('booking.updated', { durable: true });
    await channel.assertQueue('booking.cancelled', { durable: true });
    await channel.assertQueue('booking.completed', { durable: true });
    
    // Bind queues to exchange
    await channel.bindQueue('booking.created', 'booking.events', 'booking.created');
    await channel.bindQueue('booking.updated', 'booking.events', 'booking.updated');
    await channel.bindQueue('booking.cancelled', 'booking.events', 'booking.cancelled');
    await channel.bindQueue('booking.completed', 'booking.events', 'booking.completed');
    
    logger.info('Message queue setup completed');
  } catch (error) {
    logger.warn('Message queue setup failed, continuing without message queue:', error.message);
    channel = null;
  }
};

// Helper function to calculate distance between two points
const calculateDistance = (lat1, lon1, lat2, lon2) => {
  const R = 6371; // Earth's radius in kilometers
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon/2) * Math.sin(dLon/2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
  return R * c;
};

// Helper function to calculate estimated fare
const calculateFare = (distance, duration) => {
  const baseFare = 3.5; // Base fare in local currency
  const perKmRate = 1.8; // Rate per kilometer
  const perMinuteRate = 0.3; // Rate per minute
  return baseFare + (distance * perKmRate) + (duration * perMinuteRate);
};

// Helper function to find nearest available vehicle
const findNearestVehicle = async (pickupLocation) => {
  try {
    const response = await axios.get(`http://localhost:3002/api/vehicles?status=available&limit=100`);
    const availableVehicles = response.data.vehicles;
    
    if (availableVehicles.length === 0) {
      return null;
    }
    
    let nearestVehicle = null;
    let minDistance = Infinity;
    
    availableVehicles.forEach(vehicle => {
      const distance = calculateDistance(
        pickupLocation.latitude,
        pickupLocation.longitude,
        vehicle.location.latitude,
        vehicle.location.longitude
      );
      
      if (distance < minDistance) {
        minDistance = distance;
        nearestVehicle = vehicle;
      }
    });
    
    return nearestVehicle;
  } catch (error) {
    logger.error('Error finding nearest vehicle:', error);
    return null;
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

// Create new booking
app.post('/api/bookings', async (req, res) => {
  try {
    const { 
      userId, 
      pickupLocation, 
      dropoffLocation, 
      requestedTime, 
      passengerCount = 1,
      specialRequests 
    } = req.body;
    
    // Validate required fields
    if (!userId || !pickupLocation || !dropoffLocation || !requestedTime) {
      return res.status(400).json({ error: 'Required fields missing' });
    }
    
    // Calculate estimated distance and duration
    const estimatedDistance = calculateDistance(
      pickupLocation.latitude,
      pickupLocation.longitude,
      dropoffLocation.latitude,
      dropoffLocation.longitude
    );
    
    const estimatedDuration = Math.ceil(estimatedDistance * 3); // Rough estimate: 3 minutes per km
    const estimatedFare = calculateFare(estimatedDistance, estimatedDuration);
    
    // Find nearest available vehicle
    const nearestVehicle = await findNearestVehicle(pickupLocation);
    
    const bookingData = {
      id: `booking_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      userId,
      vehicleId: nearestVehicle ? nearestVehicle.id : null,
      pickupLocation: {
        ...pickupLocation,
        timestamp: new Date()
      },
      dropoffLocation,
      requestedTime: new Date(requestedTime),
      estimatedArrival: nearestVehicle ? new Date(Date.now() + 10 * 60 * 1000) : null, // 10 minutes from now
      estimatedDuration,
      estimatedDistance,
      estimatedFare,
      passengerCount,
      specialRequests,
      status: nearestVehicle ? 'confirmed' : 'pending'
    };
    
    const booking = new Booking(bookingData);
    await booking.save();
    
    // Update vehicle status if assigned
    if (nearestVehicle) {
      await axios.put(`http://localhost:3002/api/vehicles/${nearestVehicle.id}/status`, {
        status: 'busy'
      });
    }
    
    // Publish booking created event
    if (channel) {
      channel.publish('booking.events', 'booking.created', Buffer.from(JSON.stringify({
        bookingId: booking.id,
        userId: booking.userId,
        vehicleId: booking.vehicleId,
        status: booking.status,
        timestamp: new Date().toISOString()
      })));
    }
    
    // Cache booking data
    await redisClient.setEx(`booking:${booking.id}`, 3600, JSON.stringify(booking));
    
    logger.info(`Booking created: ${booking.id} for user ${userId}`);
    res.status(201).json(booking);
  } catch (error) {
    logger.error('Error creating booking:', error);
    res.status(500).json({ error: 'Failed to create booking' });
  }
});

// Get booking by ID
app.get('/api/bookings/:id', async (req, res) => {
  try {
    // Try cache first
    const cachedBooking = await redisClient.get(`booking:${req.params.id}`);
    if (cachedBooking) {
      return res.json(JSON.parse(cachedBooking));
    }
    
    const booking = await Booking.findOne({ id: req.params.id });
    
    if (!booking) {
      return res.status(404).json({ error: 'Booking not found' });
    }
    
    // Cache the result
    await redisClient.setEx(`booking:${booking.id}`, 3600, JSON.stringify(booking));
    
    res.json(booking);
  } catch (error) {
    logger.error('Error fetching booking:', error);
    res.status(500).json({ error: 'Failed to fetch booking' });
  }
});

// Get user bookings
app.get('/api/users/:userId/bookings', async (req, res) => {
  try {
    const { status, limit = 20, offset = 0 } = req.query;
    
    let query = { userId: req.params.userId };
    if (status) {
      query.status = status;
    }
    
    const bookings = await Booking.find(query)
      .limit(parseInt(limit))
      .skip(parseInt(offset))
      .sort({ createdAt: -1 });
    
    const total = await Booking.countDocuments(query);
    
    res.json({
      bookings,
      total,
      limit: parseInt(limit),
      offset: parseInt(offset)
    });
  } catch (error) {
    logger.error('Error fetching user bookings:', error);
    res.status(500).json({ error: 'Failed to fetch user bookings' });
  }
});

// Update booking status
app.put('/api/bookings/:id/status', async (req, res) => {
  try {
    const { status, actualPickupTime, actualDropoffTime, actualDistance, actualFare } = req.body;
    
    if (!status) {
      return res.status(400).json({ error: 'Status is required' });
    }
    
    const updateData = { 
      status,
      updatedAt: new Date()
    };
    
    if (actualPickupTime) updateData.actualPickupTime = new Date(actualPickupTime);
    if (actualDropoffTime) updateData.actualDropoffTime = new Date(actualDropoffTime);
    if (actualDistance) updateData.actualDistance = actualDistance;
    if (actualFare) updateData.actualFare = actualFare;
    
    // Calculate actual duration if both pickup and dropoff times are provided
    if (actualPickupTime && actualDropoffTime) {
      const pickup = new Date(actualPickupTime);
      const dropoff = new Date(actualDropoffTime);
      updateData.actualDuration = Math.round((dropoff - pickup) / (1000 * 60)); // in minutes
    }
    
    const booking = await Booking.findOneAndUpdate(
      { id: req.params.id },
      updateData,
      { new: true }
    );
    
    if (!booking) {
      return res.status(404).json({ error: 'Booking not found' });
    }
    
    // Update vehicle status if booking is completed or cancelled
    if ((status === 'completed' || status === 'cancelled') && booking.vehicleId) {
      await axios.put(`http://localhost:3002/api/vehicles/${booking.vehicleId}/status`, {
        status: 'available'
      });
    }
    
    // Publish booking updated event
    if (channel) {
      channel.publish('booking.events', 'booking.updated', Buffer.from(JSON.stringify({
        bookingId: booking.id,
        status: booking.status,
        timestamp: new Date().toISOString()
      })));
    }
    
    // Update cache
    await redisClient.setEx(`booking:${booking.id}`, 3600, JSON.stringify(booking));
    
    logger.info(`Booking status updated: ${booking.id} -> ${status}`);
    res.json(booking);
  } catch (error) {
    logger.error('Error updating booking status:', error);
    res.status(500).json({ error: 'Failed to update booking status' });
  }
});

// Cancel booking
app.put('/api/bookings/:id/cancel', async (req, res) => {
  try {
    const { cancellationReason } = req.body;
    
    const booking = await Booking.findOneAndUpdate(
      { id: req.params.id },
      { 
        status: 'cancelled',
        cancellationReason,
        updatedAt: new Date()
      },
      { new: true }
    );
    
    if (!booking) {
      return res.status(404).json({ error: 'Booking not found' });
    }
    
    // Update vehicle status if assigned
    if (booking.vehicleId) {
      await axios.put(`http://localhost:3002/api/vehicles/${booking.vehicleId}/status`, {
        status: 'available'
      });
    }
    
    // Publish booking cancelled event
    if (channel) {
      channel.publish('booking.events', 'booking.cancelled', Buffer.from(JSON.stringify({
        bookingId: booking.id,
        userId: booking.userId,
        vehicleId: booking.vehicleId,
        cancellationReason,
        timestamp: new Date().toISOString()
      })));
    }
    
    // Update cache
    await redisClient.setEx(`booking:${booking.id}`, 3600, JSON.stringify(booking));
    
    logger.info(`Booking cancelled: ${booking.id}`);
    res.json(booking);
  } catch (error) {
    logger.error('Error cancelling booking:', error);
    res.status(500).json({ error: 'Failed to cancel booking' });
  }
});

// Rate booking
app.put('/api/bookings/:id/rate', async (req, res) => {
  try {
    const { rating, feedback } = req.body;
    
    if (!rating || rating < 1 || rating > 5) {
      return res.status(400).json({ error: 'Rating must be between 1 and 5' });
    }
    
    const booking = await Booking.findOneAndUpdate(
      { id: req.params.id },
      { 
        rating,
        feedback,
        updatedAt: new Date()
      },
      { new: true }
    );
    
    if (!booking) {
      return res.status(404).json({ error: 'Booking not found' });
    }
    
    // Update cache
    await redisClient.setEx(`booking:${booking.id}`, 3600, JSON.stringify(booking));
    
    logger.info(`Booking rated: ${booking.id} - ${rating} stars`);
    res.json(booking);
  } catch (error) {
    logger.error('Error rating booking:', error);
    res.status(500).json({ error: 'Failed to rate booking' });
  }
});

// Get booking statistics
app.get('/api/bookings/statistics', async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    
    let query = {};
    if (startDate && endDate) {
      query.createdAt = {
        $gte: new Date(startDate),
        $lte: new Date(endDate)
      };
    }
    
    const totalBookings = await Booking.countDocuments(query);
    const completedBookings = await Booking.countDocuments({ ...query, status: 'completed' });
    const cancelledBookings = await Booking.countDocuments({ ...query, status: 'cancelled' });
    
    const avgRating = await Booking.aggregate([
      { $match: { ...query, rating: { $exists: true } } },
      { $group: { _id: null, avgRating: { $avg: '$rating' } } }
    ]);
    
    const avgFare = await Booking.aggregate([
      { $match: { ...query, actualFare: { $exists: true } } },
      { $group: { _id: null, avgFare: { $avg: '$actualFare' } } }
    ]);
    
    const statistics = {
      totalBookings,
      completedBookings,
      cancelledBookings,
      completionRate: totalBookings > 0 ? (completedBookings / totalBookings * 100).toFixed(2) : 0,
      cancellationRate: totalBookings > 0 ? (cancelledBookings / totalBookings * 100).toFixed(2) : 0,
      averageRating: avgRating[0]?.avgRating || 0,
      averageFare: avgFare[0]?.avgFare || 0,
      timestamp: new Date().toISOString()
    };
    
    res.json(statistics);
  } catch (error) {
    logger.error('Error fetching booking statistics:', error);
    res.status(500).json({ error: 'Failed to fetch booking statistics' });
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
      logger.info(`Booking Service running on port ${PORT}`);
    });
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
};

startServer();

module.exports = app;
