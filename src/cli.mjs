import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getConfig } from './config.mjs';
import { buildCorpusIndex } from './indexer.mjs';
import { SecurityStore } from './security.mjs';

function parseFlags(args) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { flags, positional };
}

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function verifySqliteIntegrity(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const res = db.prepare('PRAGMA integrity_check').get();
    return res?.integrity_check === 'ok';
  } finally {
    db.close();
  }
}

async function main() {
  const [cmd = 'help', ...rest] = process.argv.slice(2);
  const { flags, positional } = parseFlags(rest);
  const config = getConfig({
    corpusDir: typeof flags.corpus === 'string' ? flags.corpus : undefined,
    dataDir: typeof flags['data-dir'] === 'string' ? flags['data-dir'] : undefined,
  });

  if (cmd === 'build-index') {
    const res = buildCorpusIndex({
      corpusDir: config.corpusDir,
      indexDbPath: config.indexDbPath,
    });
    console.log(JSON.stringify({ ok: true, ...res }, null, 2));
    return;
  }

  if (cmd === 'token') {
    const sub = positional[0] || 'list';
    const store = new SecurityStore({
      stateDbPath: config.stateDbPath,
      ratePerMinuteDevice: config.ratePerMinuteDevice,
      quotaDailyTotal: config.quotaDailyTotal,
      quotaMonthlyTotal: config.quotaMonthlyTotal,
    });
    try {
      if (sub === 'issue') {
        const deviceId = flags.device || positional[1];
        if (!deviceId || typeof deviceId !== 'string') {
          throw new Error('Usage: token issue --device <device-id> [--label <description>] [--unlimited] [--raw]');
        }
        if (flags.unlimited !== undefined && flags.unlimited !== true) {
          throw new Error('--unlimited does not take a value. Omit it to apply the standard query limits.');
        }
        const issued = store.issueToken(deviceId, typeof flags.label === 'string' ? flags.label : '', {
          unlimited: flags.unlimited === true,
        });
        if (flags.raw) {
          process.stdout.write(issued.token);
        } else {
          console.log(
            JSON.stringify(
              {
                ok: true,
                device_id: issued.deviceId,
                label: issued.label,
                created_at: issued.createdAt,
                unlimited: issued.unlimited,
                bearer_token: issued.token,
                notice:
                  'Store this token securely in the client device environment variable E3DAI_MCP_TOKEN. Only its SHA-256 hash is stored on the server.',
              },
              null,
              2
            )
          );
        }
        return;
      }

      if (sub === 'revoke') {
        const deviceId = flags.device || positional[1];
        if (!deviceId || typeof deviceId !== 'string') {
          throw new Error('Usage: token revoke --device <device-id>');
        }
        const res = store.revokeToken(deviceId);
        console.log(JSON.stringify({ ok: true, ...res }, null, 2));
        return;
      }

      if (sub === 'list') {
        console.log(JSON.stringify({ ok: true, tokens: store.listTokens() }, null, 2));
        return;
      }

      throw new Error(`Unknown token subcommand: ${sub}`);
    } finally {
      store.close();
    }
  }

  if (cmd === 'stats') {
    const store = new SecurityStore({
      stateDbPath: config.stateDbPath,
      ratePerMinuteDevice: config.ratePerMinuteDevice,
      quotaDailyTotal: config.quotaDailyTotal,
      quotaMonthlyTotal: config.quotaMonthlyTotal,
    });
    try {
      console.log(JSON.stringify({ ok: true, stats: store.getStats() }, null, 2));
    } finally {
      store.close();
    }
    return;
  }

  if (cmd === 'backup') {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outDir =
      typeof flags.out === 'string'
        ? path.resolve(flags.out)
        : path.join(config.backupsDir, `e3dai-backup-${stamp}`);
    fs.mkdirSync(outDir, { recursive: true });

    const store = new SecurityStore({
      stateDbPath: config.stateDbPath,
      ratePerMinuteDevice: config.ratePerMinuteDevice,
      quotaDailyTotal: config.quotaDailyTotal,
      quotaMonthlyTotal: config.quotaMonthlyTotal,
    });
    const stateBackupPath = path.join(outDir, 'state.sqlite');
    try {
      store.backupTo(stateBackupPath);
    } finally {
      store.close();
    }

    const filesManifest = {
      'state.sqlite': { sha256: sha256File(stateBackupPath) },
    };

    let release = 'none';
    if (fs.existsSync(config.indexDbPath)) {
      const indexBackupPath = path.join(outDir, 'index.sqlite');
      const idxDb = new DatabaseSync(config.indexDbPath, { readOnly: true });
      try {
        const relRow = idxDb.prepare("SELECT value FROM meta WHERE key = 'release'").get();
        release = relRow?.value || 'unknown';
        const escaped = indexBackupPath.replace(/'/g, "''");
        idxDb.exec(`VACUUM INTO '${escaped}'`);
      } finally {
        idxDb.close();
      }
      filesManifest['index.sqlite'] = { sha256: sha256File(indexBackupPath) };
    }

    const manifest = {
      format: 'e3dai-server-backup-v1',
      created_at: new Date().toISOString(),
      release,
      files: filesManifest,
    };
    fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    console.log(JSON.stringify({ ok: true, backup_dir: outDir, release, files: Object.keys(filesManifest) }, null, 2));
    return;
  }

  if (cmd === 'restore') {
    const fromDir = typeof flags.from === 'string' ? path.resolve(flags.from) : null;
    if (!fromDir || !fs.existsSync(path.join(fromDir, 'manifest.json'))) {
      throw new Error('Usage: restore --from <backup-directory-with-manifest.json>');
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(fromDir, 'manifest.json'), 'utf8'));
    if (manifest.format !== 'e3dai-server-backup-v1' || !manifest.files) {
      throw new Error('Invalid backup manifest format.');
    }

    for (const [fname, meta] of Object.entries(manifest.files)) {
      const srcFile = path.join(fromDir, fname);
      if (!fs.existsSync(srcFile)) {
        throw new Error(`Missing backup file: ${fname}`);
      }
      const actualHash = sha256File(srcFile);
      if (actualHash !== meta.sha256) {
        throw new Error(`Checksum mismatch on backup file: ${fname}`);
      }
      if (!verifySqliteIntegrity(srcFile)) {
        throw new Error(`SQLite integrity check failed on backup file: ${fname}`);
      }
    }

    fs.mkdirSync(config.dataDir, { recursive: true });
    for (const fname of Object.keys(manifest.files)) {
      const srcFile = path.join(fromDir, fname);
      const destFile = path.join(config.dataDir, fname);
      const tmpDest = `${destFile}.restore-${Date.now()}`;
      fs.copyFileSync(srcFile, tmpDest);
      for (const walSuffix of ['-wal', '-shm']) {
        if (fs.existsSync(`${destFile}${walSuffix}`)) {
          try { fs.unlinkSync(`${destFile}${walSuffix}`); } catch {}
        }
      }
      fs.renameSync(tmpDest, destFile);
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          restored_release: manifest.release,
          restored_files: Object.keys(manifest.files),
        },
        null,
        2
      )
    );
    return;
  }

  console.log(
    [
      'E3DAI Server CLI:',
      '  node src/cli.mjs build-index',
      '  node src/cli.mjs token issue --device <id> [--label <text>] [--unlimited] [--raw]',
      '  node src/cli.mjs token list',
      '  node src/cli.mjs token revoke --device <id>',
      '  node src/cli.mjs stats',
      '  node src/cli.mjs backup [--out <dir>]',
      '  node src/cli.mjs restore --from <dir>',
    ].join('\n')
  );
}

main().catch(err => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
