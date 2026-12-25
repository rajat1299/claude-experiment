import { PrismaClient } from './pgen/client.ts'; import { PrismaPg } from '@prisma/adapter-pg'; import { execFileSync } from 'node:child_process';
const url = process.argv[2], out: any[] = [];
const cli = (...a: string[]) => { try { return execFileSync('npx', ['prisma', ...a], { encoding: 'utf8', env: { ...process.env, DB: url }, stdio: ['ignore', 'pipe', 'pipe'] }).split('\n').filter((l) => /sync|drift|No difference|warn|drop|lose/i.test(l)).map((l) => l.replace(/in \d+.*s$/, '')); } catch (e: any) { return ['FAILED ' + (e.stderr + e.stdout).slice(0, 700)]; } };
out.push(cli('db', 'push')); out.push(cli('db', 'push'));
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, application_name: 'prisma' }) });
const clean = (x: any): any => JSON.parse(JSON.stringify(x, (k, v) => (/^(made|at)$/.test(k) || (k === 'id' && typeof v === 'string') ? '-' : v)));
try {
  out.push(clean(await db.boat.create({ data: { name: 'a', len: '1.5', tags: ['x', 'y'], extra: { q: [1] }, trips: { create: [{ no: 1, crew: 2 }, { no: 2, crew: 3 }] } }, include: { trips: { orderBy: { no: 'asc' } } } })));
  out.push(await db.boat.createMany({ data: [{ name: 'b' }, { name: 'c', mood: 'DOWN' }, { name: 'a' }], skipDuplicates: true }));
  out.push(clean(await db.boat.upsert({ where: { name: 'b' }, create: { name: 'b' }, update: { len: 9 } })));
  await db.$transaction([db.trip.updateMany({ data: { crew: { increment: 1 } } }), db.boat.update({ where: { name: 'c' }, data: { tags: { push: 'z' } } })]);
  await db.$transaction(async (t) => { const b = await t.boat.findUniqueOrThrow({ where: { name: 'a' } }); await t.trip.create({ data: { no: 3, crew: 1, boatId: b.id } }); throw Error('no'); }).catch((e) => out.push(e.message));
  await db.$transaction(async (t) => { const b = await t.boat.findUniqueOrThrow({ where: { name: 'a' } }); await t.trip.create({ data: { no: 4, crew: 1, boatId: b.id } }); }, { isolationLevel: 'Serializable' });
  await db.boat.create({ data: { name: 'a' } }).catch((e) => out.push([e.code]));
  out.push(clean(await db.boat.findMany({ include: { trips: { orderBy: { no: 'asc' } }, _count: true }, orderBy: { id: 'asc' } })));
  out.push(clean(await db.trip.groupBy({ by: ['boatId'], _sum: { crew: true } })), clean(await db.$queryRaw`select name from "Boat" where mood = 'DOWN'`), clean(await db.boat.delete({ where: { name: 'a' } }).then(() => db.trip.count())));
} finally { await db.$disconnect(); for (const o of out) console.log(JSON.stringify(o)); }
