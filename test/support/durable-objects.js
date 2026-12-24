import { DatabaseSync } from "node:sqlite";

// An in-memory stand-in for the Durable Object storage that src/scheduler/ uses.
class FakeStorage {
  scheduledAlarm = null;
  // Whether a crash right now could undo a write.
  hasUnsavedWrites = false;
  #database = new DatabaseSync(":memory:");

  sql = {
    exec: (query, ...bindings) => {
      if (!/^\s*SELECT/.test(query)) this.hasUnsavedWrites = true;
      // Like Cloudflare, allow several statements when there are no bindings.
      if (bindings.length === 0 && /;\s*\S/.test(query)) {
        this.#database.exec(query);
        return cursor([]);
      }
      return cursor(this.#database.prepare(query).all(...bindings));
    },
  };

  async getAlarm() {
    return this.scheduledAlarm;
  }

  async sync() {
    this.hasUnsavedWrites = false;
  }

  async setAlarm(time) {
    this.hasUnsavedWrites = true;
    this.scheduledAlarm = Number(time);
  }

  async deleteAlarm() {
    this.hasUnsavedWrites = true;
    this.scheduledAlarm = null;
  }
}

function cursor(rows) {
  return {
    toArray: () => rows,
    one() {
      if (rows.length !== 1) throw new Error("Expected exactly one row");
      return rows[0];
    },
  };
}

// Stands in for a Durable Object binding. Objects are created on first use.
export class FakeNamespace {
  #class;
  #env;
  #objects = new Map();

  constructor(durableObjectClass, env) {
    this.#class = durableObjectClass;
    this.#env = env;
  }

  // Calls go through structuredClone, as RPC only accepts cloneable values.
  getByName(name) {
    return new Proxy(
      {},
      {
        get:
          (_, method) =>
          async (...args) => {
            // Look this up per call: a stub outlives the evicted instance.
            const { instance } = this.#get(name);
            return structuredClone(
              await instance[method](...structuredClone(args)),
            );
          },
      },
    );
  }

  names() {
    return [...this.#objects.keys()];
  }

  alarmTime(name) {
    return this.#get(name).storage.scheduledAlarm;
  }

  hasUnsavedWrites(name) {
    return this.#get(name).storage.hasUnsavedWrites;
  }

  // Drops the instance but keeps its storage, like an eviction or a deploy.
  evict(name, durableObjectClass = this.#class) {
    const { storage } = this.#get(name);
    this.#objects.set(name, this.#create(durableObjectClass, storage));
  }

  // Delivers the alarm if it is due. Cloudflare clears it before calling alarm().
  async fireAlarm(name) {
    const { instance, storage } = this.#get(name);
    if (
      storage.scheduledAlarm === null ||
      storage.scheduledAlarm > Date.now()
    ) {
      return false;
    }
    storage.scheduledAlarm = null;
    await instance.alarm();
    return true;
  }

  #create(durableObjectClass, storage) {
    return {
      instance: new durableObjectClass({ storage }, this.#env),
      storage,
    };
  }

  #get(name) {
    if (!this.#objects.has(name)) {
      this.#objects.set(name, this.#create(this.#class, new FakeStorage()));
    }
    return this.#objects.get(name);
  }
}
