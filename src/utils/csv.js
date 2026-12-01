'use strict';

/**
 * RFC-4180 CSV field serializer.
 */
function escapeCsvField(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (str.includes('"') || str.includes(',') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Format an array of values as an RFC-4180 CSV line (without trailing newline).
 */
function formatCsvRow(values) {
  return values.map(escapeCsvField).join(',');
}

/**
 * Stream rows (either an Array or an AsyncIterable / Mongoose cursor) as a CSV attachment.
 *
 * @param {object} params
 * @param {import('express').Request} params.req
 * @param {import('express').Response} params.res
 * @param {string} params.filename
 * @param {Array<{ header: string, key: string | ((row: any) => any) }>} params.columns
 * @param {Iterable<any> | AsyncIterable<any>} params.source
 * @param {number} [params.maxRows=100000]
 */
async function streamCsvAttachment({
  req,
  res,
  filename,
  columns,
  source,
  maxRows = 100000,
}) {
  const safeFilename = String(filename || 'export.csv').replace(/[^A-Za-z0-9._-]/g, '_');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);

  let clientClosed = false;
  if (req && typeof req.on === 'function') {
    req.on('close', () => {
      clientClosed = true;
    });
  }

  const headerLine = `${formatCsvRow(columns.map((c) => c.header))}\n`;
  res.write(headerLine);

  const getters = columns.map((col) =>
    typeof col.key === 'function' ? col.key : (row) => (row ? row[col.key] : '')
  );

  let count = 0;
  let buffer = '';
  const FLUSH_EVERY = 250;

  for await (const row of source) {
    if (clientClosed) break;
    if (count >= maxRows) break;

    const values = getters.map((fn) => fn(row));
    buffer += `${formatCsvRow(values)}\n`;
    count += 1;

    if (count % FLUSH_EVERY === 0) {
      const canContinue = res.write(buffer);
      buffer = '';
      if (!canContinue && typeof res.once === 'function') {
        await new Promise((resolve) => res.once('drain', resolve));
      }
    }
  }

  if (!clientClosed && buffer.length > 0) {
    res.write(buffer);
  }

  if (typeof source?.close === 'function') {
    try {
      await source.close();
    } catch {
      // Ignore cursor close errors after completion
    }
  }

  res.end();
}

module.exports = {
  escapeCsvField,
  formatCsvRow,
  streamCsvAttachment,
};
