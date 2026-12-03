const { execSync } = require('child_process');

const port = process.env.PORT || 5000;

function freePortWindows(portNum) {
  let output = '';
  try {
    output = execSync(`netstat -ano | findstr :${portNum}`, { encoding: 'utf8' });
  } catch {
    return; // nothing on that port
  }

  const pids = new Set();
  for (const line of output.split(/\r?\n/)) {
    if (!line.includes('LISTENING')) continue;
    const parts = line.trim().split(/\s+/);
    const pid = parts[parts.length - 1];
    if (pid && /^\d+$/.test(pid) && pid !== '0') {
      pids.add(pid);
    }
  }

  for (const pid of pids) {
    try {
      execSync(`taskkill /PID ${pid} /F`, { stdio: 'ignore' });
      console.log(`🔄 Freed port ${portNum} (killed PID ${pid})`);
    } catch {
      // process may already be gone
    }
  }
}

function freePortUnix(portNum) {
  let output = '';
  try {
    output = execSync(`lsof -ti tcp:${portNum}`, { encoding: 'utf8' });
  } catch {
    return;
  }

  for (const pid of output.split(/\s+/).filter(Boolean)) {
    try {
      execSync(`kill -9 ${pid}`, { stdio: 'ignore' });
      console.log(`🔄 Freed port ${portNum} (killed PID ${pid})`);
    } catch {
      // process may already be gone
    }
  }
}

if (process.platform === 'win32') {
  freePortWindows(port);
} else {
  freePortUnix(port);
}
