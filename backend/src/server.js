

const express = require('express');
const cors    = require('cors');
const path    = require('path');

const app = express();


app.use(cors());
app.use(express.json({ limit: '10kb' }));

// Static frontend
app.use(express.static(path.join(__dirname, '../../frontend')));


app.use('/api/events', require('./api/ingest'));
app.use('/api/query',  require('./api/query'));
app.use('/api',        require('./api/query')); // also mount aggregations at /api/aggregations

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', ts: new Date().toISOString() });
});


app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, '../../frontend/index.html'));
});

app.use((err, _req, res, _next) => {
  console.error('[Unhandled]', err);
  res.status(500).json({ status: 'error', message: 'Internal server error' });
});


const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\n  ✦  Fault-Tolerant Processor`);
  console.log(`  →  http://localhost:${PORT}\n`);
});

module.exports = app;
