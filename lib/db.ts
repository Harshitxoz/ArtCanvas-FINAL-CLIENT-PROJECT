import { MongoClient, ServerApiVersion, Db } from "mongodb";

const uri = process.env.MONGODB_URI;
if (!uri) {
  console.warn("MONGODB_URI is not configured. Database-backed features will be unavailable.");
}

declare global {
  var __artcanvasMongoClient: MongoClient | undefined;
  var __artcanvasMongoConnectPromise: Promise<MongoClient> | undefined;
}

const client =
  globalThis.__artcanvasMongoClient ??
  (uri
    ? new MongoClient(uri, {
        serverApi: { version: ServerApiVersion.v1, strict: true, deprecationErrors: true },
        maxPoolSize: 20,
        minPoolSize: 2,
        maxIdleTimeMS: 60_000,
        serverSelectionTimeoutMS: 5_000,
        connectTimeoutMS: 5_000,
        socketTimeoutMS: 15_000,
      })
    : undefined);

if (client) {
  globalThis.__artcanvasMongoClient = client;
}

export async function getMongoClient(): Promise<MongoClient> {
  if (!client) throw new Error("MongoDB is not configured.");
  if (!globalThis.__artcanvasMongoConnectPromise) {
    globalThis.__artcanvasMongoConnectPromise = client.connect().catch((err) => {
      globalThis.__artcanvasMongoConnectPromise = undefined;
      throw err;
    });
  }
  return globalThis.__artcanvasMongoConnectPromise;
}

export async function getDb(): Promise<Db> {
  const c = await getMongoClient();
  return c.db(process.env.MONGODB_DB || "artcanvas");
}
