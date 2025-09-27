const express = require('express');
const { v4: uuidv4 } = require('uuid');
const cron = require('node-cron');
const winston = require('winston');
const axios = require('axios');
require('dotenv').config();

const app = express();
app.use(express.json());

// Configure logger
const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new winston.transports.File({ filename: 'logs/iot-data.log' }),
    new winston.transports.Console()
  ]
});

// Taxi fleet simulation
class TaxiFleet {
  constructor() {
    this.taxis = [];
    this.running = false;
    this.initializeFleet();
  }

  initializeFleet() {
    // Initialize 50 taxis for simulation
    for (let i = 0; i < 50; i++) {
      this.taxis.push({
        id: uuidv4(),
        licensePlate: `TAXI-${String(i + 1).padStart(3, '0')}`,
        status: Math.random() > 0.3 ? 'available' : 'busy',
        location: {
          latitude: 22.3193 + (Math.random() - 0.5) * 0.1, // Hong Kong area
          longitude: 114.1694 + (Math.random() - 0.5) * 0.1,
          timestamp: new Date().toISOString()
        },
        battery: Math.floor(Math.random() * 100),
        speed: Math.floor(Math.random() * 60),
        passengerCount: 0,
        lastMaintenance: new Date(Date.now() - Math.random() * 30 * 24 * 60 * 60 * 1000),
        totalDistance: Math.floor(Math.random() * 50000),
        fuelEfficiency: 8 + Math.random() * 4, // km/L
        temperature: 20 + Math.random() * 15,
        engineStatus: 'running',
        doorsLocked: true,
        gpsSignal: Math.random() > 0.1 ? 'strong' : 'weak'
      });
    }
    logger.info(`Initialized fleet with ${this.taxis.length} taxis`);
  }

  updateTaxiData() {
    this.taxis.forEach(taxi => {
      // Simulate movement
      const moveDistance = 0.001; // Small movement for simulation
      taxi.location.latitude += (Math.random() - 0.5) * moveDistance;
      taxi.location.longitude += (Math.random() - 0.5) * moveDistance;
      taxi.location.timestamp = new Date().toISOString();

      // Simulate battery consumption
      taxi.battery = Math.max(0, taxi.battery - Math.random() * 0.5);
      if (taxi.battery < 20) {
        taxi.status = 'charging';
      }

      // Simulate speed changes
      taxi.speed = Math.floor(Math.random() * 60);

      // Simulate temperature changes
      taxi.temperature = 20 + Math.random() * 15;

      // Simulate status changes
      if (taxi.status === 'available' && Math.random() > 0.95) {
        taxi.status = 'busy';
        taxi.passengerCount = Math.floor(Math.random() * 4) + 1;
      } else if (taxi.status === 'busy' && Math.random() > 0.98) {
        taxi.status = 'available';
        taxi.passengerCount = 0;
      }

      // Update total distance
      taxi.totalDistance += Math.random() * 2;
    });
  }

  getTaxiData() {
    return this.taxis.map(taxi => ({
      id: taxi.id,
      licensePlate: taxi.licensePlate,
      status: taxi.status,
      location: taxi.location,
      battery: Math.round(taxi.battery * 100) / 100,
      speed: taxi.speed,
      passengerCount: taxi.passengerCount,
      temperature: Math.round(taxi.temperature * 100) / 100,
      engineStatus: taxi.engineStatus,
      doorsLocked: taxi.doorsLocked,
      gpsSignal: taxi.gpsSignal,
      lastMaintenance: taxi.lastMaintenance,
      totalDistance: Math.round(taxi.totalDistance),
      fuelEfficiency: Math.round(taxi.fuelEfficiency * 100) / 100
    }));
  }

  async sendToNodeRed() {
    try {
      const data = {
        timestamp: new Date().toISOString(),
        fleet: this.getTaxiData(),
        totalTaxis: this.taxis.length,
        availableTaxis: this.taxis.filter(t => t.status === 'available').length,
        busyTaxis: this.taxis.filter(t => t.status === 'busy').length,
        chargingTaxis: this.taxis.filter(t => t.status === 'charging').length
      };

      // Send to Node-RED via HTTP
      await axios.post('http://localhost:1881/iot-data', data, {
        headers: { 'Content-Type': 'application/json' }
      });

      logger.info(`Sent data for ${data.totalTaxis} taxis to Node-RED`);
    } catch (error) {
      logger.error('Failed to send data to Node-RED:', error.message);
    }
  }

  startSimulation() {
    if (this.running) return;
    
    this.running = true;
    logger.info('Starting taxi fleet simulation...');

    // Update taxi data every 5 seconds
    cron.schedule('*/5 * * * * *', () => {
      this.updateTaxiData();
    });

    // Send data to Node-RED every 10 seconds
    cron.schedule('*/10 * * * * *', () => {
      this.sendToNodeRed();
    });
  }

  stopSimulation() {
    this.running = false;
    logger.info('Stopped taxi fleet simulation');
  }
}

// Initialize taxi fleet
const fleet = new TaxiFleet();

// API endpoints
app.get('/api/fleet/status', (req, res) => {
  res.json({
    running: fleet.running,
    totalTaxis: fleet.taxis.length,
    timestamp: new Date().toISOString()
  });
});

app.get('/api/fleet/data', (req, res) => {
  res.json({
    timestamp: new Date().toISOString(),
    fleet: fleet.getTaxiData()
  });
});

app.post('/api/fleet/start', (req, res) => {
  fleet.startSimulation();
  res.json({ message: 'Fleet simulation started' });
});

app.post('/api/fleet/stop', (req, res) => {
  fleet.stopSimulation();
  res.json({ message: 'Fleet simulation stopped' });
});

app.get('/api/fleet/:id', (req, res) => {
  const taxi = fleet.taxis.find(t => t.id === req.params.id);
  if (!taxi) {
    return res.status(404).json({ error: 'Taxi not found' });
  }
  res.json(taxi);
});

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ 
    status: 'healthy', 
    timestamp: new Date().toISOString(),
    uptime: process.uptime()
  });
});

// Start server
const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  logger.info(`IoT Data Collection service running on port ${PORT}`);
  
  // Auto-start simulation
  setTimeout(() => {
    fleet.startSimulation();
  }, 5000);
});

module.exports = app;
