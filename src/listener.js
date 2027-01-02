// The "network printer" Petpooja prints to. It only reads: nothing is ever sent back.
const net = require('net');
const { splitJobs } = require('./kot');

// Windows may keep one connection open and send several KOTs through it, so a pause ends the JOB, never the connection.
function createKotListener(onJob, { idleMs = 1500, onError = e => console.error('KOT:', e.message) } = {}) {
  return net.createServer(sock => {
    let chunks = [], idle;
    const flush = () => {
      clearTimeout(idle);
      const buf = Buffer.concat(chunks); chunks = [];
      if (!buf.length) return;
      for (const job of splitJobs(buf)) { try { onJob(job, sock.remoteAddress); } catch (e) { onError(e); } }   // one bad job must not lose the others
    };
    sock.on('data', d => { chunks.push(d); clearTimeout(idle); idle = setTimeout(flush, idleMs); });
    sock.on('end', flush); sock.on('close', flush);
    sock.on('error', onError);
  });
}

module.exports = { createKotListener };
