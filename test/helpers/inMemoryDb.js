'use strict';

function cloneDoc(doc) {
  return JSON.parse(JSON.stringify(doc));
}

function matchesCondition(value, cond) {
  if (cond === null || typeof cond !== 'object' || Array.isArray(cond) || cond instanceof RegExp) {
    if (cond instanceof RegExp) {
      return value != null && cond.test(String(value));
    }
    return value === cond;
  }

  for (const [op, expected] of Object.entries(cond)) {
    switch (op) {
      case '$in': {
        if (!Array.isArray(expected)) return false;
        if (!expected.includes(value)) return false;
        break;
      }
      case '$nin': {
        if (!Array.isArray(expected)) return false;
        if (expected.includes(value)) return false;
        break;
      }
      case '$ne': {
        if (value === expected) return false;
        break;
      }
      case '$exists': {
        const exists = value !== undefined;
        if (Boolean(expected) !== exists) return false;
        break;
      }
      case '$gte': {
        if (typeof value !== 'number' || !(value >= expected)) return false;
        break;
      }
      case '$lte': {
        if (typeof value !== 'number' || !(value <= expected)) return false;
        break;
      }
      case '$gt': {
        if (typeof value !== 'number' || !(value > expected)) return false;
        break;
      }
      case '$lt': {
        if (typeof value !== 'number' || !(value < expected)) return false;
        break;
      }
      case '$regex': {
        if (value == null) return false;
        const flags = cond.$options || '';
        const re = expected instanceof RegExp ? expected : new RegExp(expected, flags);
        if (!re.test(String(value))) return false;
        break;
      }
      case '$options':
        break;
      default:
        return false;
    }
  }
  return true;
}

function matchesFilter(doc, filter = {}) {
  if (!filter || Object.keys(filter).length === 0) return true;

  for (const [key, cond] of Object.entries(filter)) {
    if (key === '$and') {
      if (!Array.isArray(cond) || !cond.every((sub) => matchesFilter(doc, sub))) {
        return false;
      }
      continue;
    }
    if (key === '$or') {
      if (!Array.isArray(cond) || !cond.some((sub) => matchesFilter(doc, sub))) {
        return false;
      }
      continue;
    }
    if (!matchesCondition(doc[key], cond)) {
      return false;
    }
  }
  return true;
}

function applyProjection(doc, projection) {
  const copy = cloneDoc(doc);
  if (!projection || typeof projection !== 'object') return copy;

  const entries = Object.entries(projection);
  if (entries.length === 0) return copy;

  const includeKeys = entries.filter(([k, v]) => k !== '_id' && Boolean(v)).map(([k]) => k);
  const excludeId = projection._id === 0 || projection._id === false;

  if (includeKeys.length > 0) {
    const projected = {};
    if (!excludeId && copy._id !== undefined) {
      projected._id = copy._id;
    }
    for (const k of includeKeys) {
      if (copy[k] !== undefined) {
        projected[k] = copy[k];
      }
    }
    return projected;
  }

  for (const [k, v] of entries) {
    if (!v) delete copy[k];
  }
  return copy;
}

class MockQuery {
  constructor(rowsProvider) {
    this._rowsProvider = rowsProvider;
    this._sort = null;
    this._skip = 0;
    this._limit = null;
  }

  sort(spec) {
    this._sort = spec;
    return this;
  }

  skip(n) {
    this._skip = Math.max(0, Number(n) || 0);
    return this;
  }

  limit(n) {
    this._limit = Math.max(0, Number(n) || 0);
    return this;
  }

  lean() {
    return this;
  }

  async exec() {
    let rows = this._rowsProvider();
    if (this._sort && typeof this._sort === 'object') {
      const entries = Object.entries(this._sort);
      if (entries.length === 1 && entries[0][0] === '_id' && entries[0][1] === -1) {
        rows = [...rows].reverse();
      }
    }
    if (this._skip > 0) {
      rows = rows.slice(this._skip);
    }
    if (this._limit !== null) {
      rows = rows.slice(0, this._limit);
    }
    return rows;
  }

  cursor() {
    const self = this;
    return (async function* generateRows() {
      const rows = await self.exec();
      for (const row of rows) {
        yield row;
      }
    })();
  }

  then(onFulfilled, onRejected) {
    return this.exec().then(onFulfilled, onRejected);
  }
}

class MockModel {
  constructor(name, schema, initialDocs = [], queryLog = []) {
    this.modelName = name;
    this.schema = schema;
    this._docs = initialDocs.map((d, idx) => ({ _id: d._id ?? `${name}_${idx + 1}`, ...cloneDoc(d) }));
    this._nextSeq = this._docs.length + 1;
    this.queryLog = queryLog;
    this.createdIndexes = [];

    const modelRef = this;
    this.collection = {
      async createIndex(spec) {
        modelRef.createdIndexes.push(spec);
        return JSON.stringify(spec);
      },
      aggregate(pipeline) {
        return (async function* runAggregate() {
          let working = [...modelRef._docs];
          for (const stage of pipeline) {
            if (stage.$match) {
              working = working.filter((d) => matchesFilter(d, stage.$match));
            } else if (stage.$project) {
              working = working.map((d) => {
                const proj = {};
                for (const [outKey, expr] of Object.entries(stage.$project)) {
                  if (typeof expr === 'string' && expr.startsWith('$')) {
                    proj[outKey] = d[expr.slice(1)];
                  } else if (expr && Array.isArray(expr.$ifNull)) {
                    for (const ref of expr.$ifNull) {
                      const val = typeof ref === 'string' && ref.startsWith('$') ? d[ref.slice(1)] : ref;
                      if (val !== undefined && val !== null) {
                        proj[outKey] = val;
                        break;
                      }
                    }
                  }
                }
                return proj;
              });
            } else if (stage.$group && stage.$group._id) {
              if (typeof stage.$group._id === 'string' && stage.$group._id.startsWith('$')) {
                const field = stage.$group._id.slice(1);
                const seen = new Set();
                const grouped = [];
                for (const d of working) {
                  const val = d[field];
                  const key = JSON.stringify(val);
                  if (!seen.has(key)) {
                    seen.add(key);
                    grouped.push({ _id: val });
                  }
                }
                working = grouped;
              } else if (typeof stage.$group._id === 'object') {
                const seen = new Set();
                const grouped = [];
                for (const d of working) {
                  const idObj = {};
                  for (const [k, ref] of Object.entries(stage.$group._id)) {
                    idObj[k] = typeof ref === 'string' && ref.startsWith('$') ? d[ref.slice(1)] : ref;
                  }
                  const key = JSON.stringify(idObj);
                  if (!seen.has(key)) {
                    seen.add(key);
                    grouped.push({ _id: idObj });
                  }
                }
                working = grouped;
              }
            }
          }
          for (const item of working) {
            yield cloneDoc(item);
          }
        })();
      },
    };
  }

  find(filter = {}, projection = null) {
    this.queryLog.push({ collection: this.modelName, op: 'find', filter: cloneDoc(filter) });
    return new MockQuery(() =>
      this._docs.filter((d) => matchesFilter(d, filter)).map((d) => applyProjection(d, projection))
    );
  }

  findOne(filter = {}, projection = null) {
    this.queryLog.push({ collection: this.modelName, op: 'findOne', filter: cloneDoc(filter) });
    return new MockQuery(() => {
      const hit = this._docs.find((d) => matchesFilter(d, filter));
      return hit ? applyProjection(hit, projection) : null;
    });
  }

  async findOneAndUpdate(filter, replacement, options = {}) {
    const idx = this._docs.findIndex((d) => matchesFilter(d, filter));
    if (idx >= 0) {
      this._docs[idx] = { ...this._docs[idx], ...cloneDoc(replacement) };
      return cloneDoc(this._docs[idx]);
    }
    if (options.upsert) {
      const doc = { _id: replacement._id ?? `${this.modelName}_${this._nextSeq++}`, ...cloneDoc(replacement) };
      this._docs.push(doc);
      return cloneDoc(doc);
    }
    return null;
  }

  async countDocuments(filter = {}) {
    this.queryLog.push({ collection: this.modelName, op: 'countDocuments', filter: cloneDoc(filter) });
    return this._docs.filter((d) => matchesFilter(d, filter)).length;
  }

  async estimatedDocumentCount() {
    return this._docs.length;
  }

  async distinct(field, filter = {}) {
    this.queryLog.push({ collection: this.modelName, op: 'distinct', field, filter: cloneDoc(filter) });
    const seen = new Set();
    const out = [];
    for (const doc of this._docs) {
      if (!matchesFilter(doc, filter)) continue;
      const val = doc[field];
      if (val !== undefined && !seen.has(val)) {
        seen.add(val);
        out.push(val);
      }
    }
    return out;
  }

  async insertMany(docs = []) {
    const inserted = docs.map((d) => {
      const doc = { _id: d._id ?? `${this.modelName}_${this._nextSeq++}`, ...cloneDoc(d) };
      this._docs.push(doc);
      return cloneDoc(doc);
    });
    return inserted;
  }
}

class InMemoryDb {
  constructor(seedCollections = {}) {
    this.models = {};
    this._seed = seedCollections;
    this.queryLog = [];
  }

  seed(collectionName, docs) {
    this._seed[collectionName] = docs;
    if (this.models[collectionName]) {
      this.models[collectionName]._docs = docs.map((d, i) => ({
        _id: d._id ?? `${collectionName}_${i + 1}`,
        ...cloneDoc(d),
      }));
    }
  }

  model(name, schema, collectionName = name) {
    const key = collectionName || name;
    if (!this.models[key]) {
      this.models[key] = new MockModel(key, schema, this._seed[key] || [], this.queryLog);
    }
    return this.models[key];
  }

  deleteModel(name) {
    delete this.models[name];
  }

  listCollections() {
    const names = new Set([...Object.keys(this._seed), ...Object.keys(this.models)]);
    return {
      async toArray() {
        return Array.from(names).map((name) => ({ name }));
      },
    };
  }

  collection(name) {
    if (!this.models[name]) {
      this.models[name] = new MockModel(name, null, this._seed[name] || [], this.queryLog);
    }
    return this.models[name].collection;
  }
}

module.exports = {
  InMemoryDb,
  matchesFilter,
};
