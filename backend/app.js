const express = require('express');
const cors = require('cors');

function createApp() {
  const app = express();

  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  const allowedOrigins = [
    'http://localhost:5500',
    'http://127.0.0.1:5500',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://localhost:4173',
    'http://127.0.0.1:4173',
    'https://rent-flow-frontend.onrender.com'
  ];
  if (process.env.FRONTEND_URL) allowedOrigins.push(process.env.FRONTEND_URL);

  app.use(cors({
    origin: allowedOrigins,
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Location-Id',
      'X-Location-Token',
      'X-Webhook-Secret',
      'X-API-Key'
    ]
  }));

  app.use((req, res, next) => {
    res.removeHeader('X-Frame-Options');
    res.setHeader('Content-Security-Policy', 'frame-ancestors *');
    next();
  });

  app.use('/api/transactions', require('./routes/transactions'));
  app.use('/api/stats', require('./routes/stats'));
  app.use('/api/dashboard-token', require('./routes/dashboardToken'));
  app.use('/dashboard', require('./routes/dashboard'));

  app.get('/', (req, res) => {
    res.json({
      message: 'Rent Flow Dashboard API is running',
      status: 'healthy',
      timestamp: new Date().toISOString()
    });
  });

  return app;
}

module.exports = { createApp };
