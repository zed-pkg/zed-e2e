#!/usr/bin/env node
// Exits 0 once HOST:PORT accepts a TCP connection within a second.
import { connect } from 'node:net';

const [host, port] = process.argv.slice(2);
const socket = connect({ host, port: Number(port) });
socket.setTimeout(1000, () => socket.destroy(new Error(`connecting to ${host}:${port} timed out`)));
socket.on('connect', () => socket.destroy());
socket.on('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
