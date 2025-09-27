// Configuration file for IoT Data Collection
module.exports = {
  // Server Configuration
  port: process.env.PORT || 3001,
  nodeEnv: process.env.NODE_ENV || 'development',

  // Node-RED Configuration
  nodeRedUrl: process.env.NODERED_URL || 'http://localhost:1880',
  nodeRedEndpoint: process.env.NODERED_ENDPOINT || '/iot-data',

  // Logging Configuration
  logLevel: process.env.LOG_LEVEL || 'info',
  logFile: process.env.LOG_FILE || 'logs/iot-data.log',

  // Simulation Configuration
  simulationInterval: parseInt(process.env.SIMULATION_INTERVAL) || 5000,
  dataSendInterval: parseInt(process.env.DATA_SEND_INTERVAL) || 10000,
  fleetSize: parseInt(process.env.FLEET_SIZE) || 50,

  // AWS Configuration
  aws: {
    region: process.env.AWS_REGION || 'us-east-1',
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
  },

  // Database Configuration
  database: {
    mongodb: process.env.MONGODB_URI || 'mongodb://localhost:27017/taxi-fleet',
    redis: process.env.REDIS_URL || 'redis://localhost:6379'
  },

  // Message Queue Configuration
  messageQueue: {
    rabbitmq: process.env.RABBITMQ_URL || 'amqp://localhost:5672'
  },

  // Taxi Fleet Configuration
  taxiFleet: {
    minBattery: 20,
    maxSpeed: 60,
    minTemperature: 20,
    maxTemperature: 35,
    moveDistance: 0.001,
    batteryConsumptionRate: 0.5,
    statusChangeProbability: 0.05
  }
};
