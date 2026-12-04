// Rodar sem interface: `node src/cli.cjs` (útil para Linux/Oracle Cloud).
const path = require('path');
const { start } = require('./server.cjs');

const dataDir = process.env.AHG_DATA || path.join(__dirname, '..', 'data');
const binDir = process.env.AHG_BIN || path.join(__dirname, '..', 'bin');
const srv = start({ dataDir, binDir, log: (m) => console.log(new Date().toISOString(), m) });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { srv.stop(); process.exit(0); });
