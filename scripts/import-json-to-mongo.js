import { readFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';

const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB || 'finalsemicolon';

if (!uri) {
  console.error('MONGODB_URI environment variable is missing.');
  process.exit(1);
}

const data = JSON.parse(readFileSync('./data/db.json', 'utf8'));

if (
  !data ||
  typeof data.participants !== 'object' ||
  !data.participants ||
  typeof data.game !== 'object' ||
  !data.game
) {
  console.error('The existing JSON database has an unexpected structure.');
  process.exit(1);
}

const expectedCount = Object.keys(data.participants).length;
const client = new MongoClient(uri);

try {
  await client.connect();

  const database = client.db(dbName);
  const collection = database.collection('game_state');

  const existing = await collection.findOne({ _id: 'main' });

  if (existing) {
    console.error('STOP: A game record already exists in MongoDB.');
    console.error('Nothing was overwritten. Check Atlas before proceeding.');
    process.exitCode = 1;
  } else {
    await collection.insertOne({
      _id: 'main',
      participants: data.participants,
      game: data.game,
      updatedAt: new Date()
    });

    const imported = await collection.findOne({ _id: 'main' });
    const actualCount = Object.keys(imported?.participants || {}).length;

    console.log('Migration completed.');
    console.log('Participants in JSON:', expectedCount);
    console.log('Participants in MongoDB:', actualCount);

    if (actualCount !== expectedCount) {
      console.error('Verification failed. Do not deploy yet.');
      process.exitCode = 1;
    } else {
      console.log('Participant count verified successfully.');
      console.log('Game settings imported successfully.');
    }
  }
} catch (error) {
  console.error('Migration failed:', error.message);
  process.exitCode = 1;
} finally {
  await client.close();
}
