'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { createApp } = require('../src/app');
const { clearAnnotationCaches } = require('../src/services/annotationService');
const { clearDomainCaches } = require('../src/services/domainService');
const { clearResultCaches } = require('../src/services/resultService');
const { InMemoryDb } = require('./helpers/inMemoryDb');

function buildFullFixtureDbs() {
  const wheatDb = new InMemoryDb({
    go_aestivums: [
      {
        gene: 'TraesCS3A02G154800',
        term: 'GO:0004672',
        description: 'protein kinase activity',
        definition: 'Catalysis of phosphorylation, ATP-dependent',
        evidence: 'IEA',
        ontology: 'molecular_function',
      },
      {
        gene: 'TraesCS6A02G059000',
        term: 'GO:0005515',
        description: 'protein binding',
        definition: 'Binding to a protein',
        evidence: 'IDA',
        ontology: 'molecular_function',
      },
    ],
    interpro_aestivums: [
      {
        gene: 'TraesCS3A02G154800',
        length: 420,
        interpro_id: 'IPR000719',
        sourcedb: 'Pfam',
        domain: 'PF00069',
        domain_description: 'Protein kinase domain',
        score: 1.2e-50,
      },
      {
        gene: 'TraesCS6A02G059000',
        length: 910,
        interpro_id: 'IPR002182',
        sourcedb: 'Pfam',
        domain: 'PF00931',
        domain_description: 'NB-ARC domain',
        score: 3.4e-30,
      },
    ],
    kegg_aestivums: [
      { gene: 'TraesCS3A02G154800', pathway: 'ko04075', description: 'Plant hormone signal transduction' },
    ],
    local_aestivums: [
      { gene: 'TraesCS3A02G154800', location: 'Nucleus' },
    ],
    tf_aestivums: [
      { gene: 'TraesCS3A02G154800', tf_family: 'WRKY' },
    ],
    effector_tindicas: [
      {
        gene: 'OAJ01838',
        length: 195,
        description: 'Secreted virulence factor',
        type: 'effector protein',
      },
      {
        gene: 'OAJ06429',
        length: 340,
        description: 'Cell wall hydrolase',
        type: 'secretory protein',
      },
    ],
    interolog_aestivums: [
      { qseqid: 'TraesCS3A02G154800', sseqid: 'P84040', pident: 90, qcovs: 92, evalue: 1e-40, intdb: 'hpidb' },
    ],
    interolog_tindicas: [
      { qseqid: 'OAJ01838', sseqid: 'P60010', pident: 89, qcovs: 91, evalue: 1e-35, intdb: 'hpidb' },
    ],
    hpidbs: [
      {
        ProteinA: 'P84040',
        ProteinB: 'P60010',
        Method: 'two hybrid',
        Type: 'physical association',
        Confidence: 0.81,
        PMID: 24034245,
      },
    ],
    domain_3did_aestivums: [
      {
        Host_Protein: 'TraesCS3A02G154800',
        Pathogen_Protein: 'OAJ01838',
        ProteinA: 'PF00069',
        ProteinB: 'PF00400',
        DomainA_name: 'Pkinase',
        DomainA_interpro: 'IPR000719',
        DomainB_name: 'WD40',
        DomainB_interpro: 'IPR001680',
        Score: 5.5,
      },
    ],
    domain_iddi_aestivums: [
      {
        Host_Protein: 'TraesCS6A02G059000',
        Pathogen_Protein: 'OAJ06429',
        ProteinA: 'PF00931',
        ProteinB: 'PF00188',
        DomainA_name: 'NB-ARC',
        DomainA_interpro: 'IPR002182',
        DomainB_name: 'CAP',
        DomainB_interpro: 'IPR014044',
        Score: 7.1,
      },
    ],
  });

  const resultsDb = new InMemoryDb();
  return { wheatDb, resultsDb };
}

test('HTTP routes work across /api and /wheatbackend/api including CSV exports and 0-hit sentinels', async (t) => {
  clearAnnotationCaches();
  clearDomainCaches();
  clearResultCaches();

  const { wheatDb, resultsDb } = buildFullFixtureDbs();
  const app = createApp({ wheatDb, resultsDb });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => server.close());

  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  // 1. Health on both mounts
  for (const prefix of ['/api', '/wheatbackend/api']) {
    const healthRes = await fetch(`${base}${prefix}/health`);
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { ok: true, service: 'wheatbackend' });
  }

  // 2. GO annotation: page=0 -> skip=0, isoform .1 stripping, indirect minLength/maxLength via interpro_aestivums
  const goIsoformRes = await fetch(`${base}/api/go?species=aestivums&gene=TraesCS3A02G154800.1&page=0&size=25`);
  const goIsoformJson = await goIsoformRes.json();
  assert.equal(goIsoformJson.total, 1);
  assert.equal(goIsoformJson.data[0].gene, 'TraesCS3A02G154800');

  const goLenRes = await fetch(`${base}/wheatbackend/api/go?species=aestivum&minLength=800&maxLength=1000`);
  const goLenJson = await goLenRes.json();
  assert.equal(goLenJson.total, 1);
  assert.equal(goLenJson.data[0].gene, 'TraesCS6A02G059000');

  // Partial prefix match on single token
  const goPrefixRes = await fetch(`${base}/api/go?species=aestivum&gene=TraesCS6A02G`);
  const goPrefixJson = await goPrefixRes.json();
  assert.equal(goPrefixJson.total, 1);
  assert.equal(goPrefixJson.data[0].gene, 'TraesCS6A02G059000');

  // CSV export on /api/go
  const goCsvRes = await fetch(`${base}/api/go?species=aestivum&format=csv`);
  assert.equal(goCsvRes.status, 200);
  assert.match(goCsvRes.headers.get('content-type') || '', /text\/csv/);
  const goCsvText = await goCsvRes.text();
  assert.ok(goCsvText.includes('"Catalysis of phosphorylation, ATP-dependent"'));

  // 3. Graceful empty responses on /tf?species=tindica and /effector?species=aestivum
  const tfTindica = await (await fetch(`${base}/api/tf?species=tindica`)).json();
  assert.deepEqual(tfTindica, { data: [], total: 0 });

  const effWheat = await (await fetch(`${base}/api/effector?species=aestivum`)).json();
  assert.deepEqual(effWheat, { data: [], total: 0 });

  const effLegacy = await (await fetch(`${base}/api/effector?species=effector%20protein`)).json();
  assert.equal(effLegacy.total, 1);
  assert.equal(effLegacy.data[0].gene, 'OAJ01838');

  // 4. POST /api/ppi -> GET /api/results -> GET /api/network -> GET /api/download?format=csv
  const ppiRes = await fetch(`${base}/wheatbackend/api/ppi`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      category: 'consensus',
      hspecies: 'interolog_aestivums',
      pspecies: 'interolog_tindicas',
      hi: 80,
      hc: 80,
      he: 1e-20,
      pi: 80,
      pc: 80,
      pe: 1e-20,
      intdb: 'hpidb',
      domdb: ['3DID'],
      stype: 'accession',
      ids: 'host',
      genes: 'TraesCS3A02G154800.1',
    }),
  });
  assert.equal(ppiRes.status, 200);
  const resultId = await ppiRes.json();
  assert.match(resultId, /^kbunt\d+results$/);

  const jobRes = await (await fetch(`${base}/api/results/?results=${resultId}&page=0&size=25`)).json();
  assert.equal(jobRes.total, 1);
  assert.equal(jobRes.hostcount, 1);
  assert.equal(jobRes.pathogencount, 1);
  assert.equal(jobRes.category, 'consensus');

  const netRes = await (await fetch(`${base}/api/network/?results=${resultId}&limit=2500`)).json();
  assert.equal(netRes.total, 1);
  assert.equal(netRes.returned, 1);
  assert.equal(netRes.truncated, false);

  const dlCsv = await (await fetch(`${base}/api/download/?results=${resultId}&format=csv`)).text();
  assert.ok(dlCsv.includes('TraesCS3A02G154800,OAJ01838'));

  // 0-hit PPI job inserts sentinel and returns total: 0
  const zeroId = await (
    await fetch(`${base}/api/ppi`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        category: 'interolog',
        hspecies: 'aestivum',
        genes: 'NONEXISTENT_GENE_999',
        stype: 'accession',
        ids: 'host',
      }),
    })
  ).json();
  const zeroResults = await (await fetch(`${base}/api/results/?results=${zeroId}`)).json();
  assert.equal(zeroResults.total, 0);
  assert.deepEqual(zeroResults.results, []);

  // 5. Domain endpoints (multi-DB comma string from legacy frontend + domain network + CSV download)
  const domNet = await (
    await fetch(`${base}/api/network/?category=domain&species=aestivums&intdb=3DID,IDDI&limit=1`)
  ).json();
  assert.equal(domNet.total, 2);
  assert.equal(domNet.returned, 1);
  assert.equal(domNet.truncated, true);

  const domDlCsv = await (
    await fetch(`${base}/api/domain_download/?species=aestivums&intdb=3DID,IDDI&format=csv`)
  ).text();
  assert.ok(domDlCsv.includes('IPR000719'));
  assert.ok(domDlCsv.includes('IPR002182'));
});

function walkJsAndConfigFiles(rootDir) {
  const results = [];
  const entries = fs.readdirSync(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    if (
      entry.name === 'node_modules' ||
      entry.name === '.git' ||
      entry.name === 'package-lock.json' ||
      entry.name === '.env' ||
      /\.(db|sqlite|sqlite3|wal|shm|journal)$/i.test(entry.name)
    ) {
      continue;
    }
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkJsAndConfigFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

test('all JS files pass `node --check`, avoid deprecated `.count()`, and contain zero confidential tokens', () => {
  const repoRoot = path.resolve(__dirname, '..');
  const allFiles = walkJsAndConfigFiles(repoRoot);
  const jsFiles = allFiles.filter((f) => f.endsWith('.js'));
  assert.ok(jsFiles.length >= 15);

  for (const jsFile of jsFiles) {
    execFileSync(process.execPath, ['--check', jsFile]);
  }

  // Ensure deprecated Mongoose `.count(` is absent across src/ and scripts/
  const prodJsFiles = jsFiles.filter(
    (f) => f.includes(`${path.sep}src${path.sep}`) || f.includes(`${path.sep}scripts${path.sep}`)
  );
  for (const file of prodJsFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert.ok(!/\.count\s*\(/.test(content), `Deprecated .count() found in ${path.basename(file)}`);
    assert.ok(!/sqlite3|hpinterolog|child_process/.test(content), `Legacy Python/SQLite ref in ${path.basename(file)}`);
  }

  // Construct forbidden confidential patterns dynamically so this test file itself stays clean
  const forbiddenTokens = [
    ['usu', '24'].join(''),
    ['bacha', '24'].join(''),
    ['lab', 'admin'].join(''),
    ['dock_', 'user'].join(''),
    ['naveen', '.duhan'].join(''),
    ['/', 'Users', '/'].join(''),
    ['/', 'home', '/'].join(''),
  ];

  for (const file of allFiles) {
    const content = fs.readFileSync(file, 'utf8');
    for (const token of forbiddenTokens) {
      assert.ok(
        !content.toLowerCase().includes(token.toLowerCase()),
        `Forbidden confidential string found in ${path.relative(repoRoot, file)}`
      );
    }
  }
});
