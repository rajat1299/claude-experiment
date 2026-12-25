import sys, asyncio, asyncpg, json, datetime as dt, uuid
from decimal import Decimal
out=[]
async def main():
    p=await asyncpg.create_pool(sys.argv[1],min_size=2,max_size=4,server_settings={'application_name':'apg'})
    async with p.acquire() as c:
        await c.execute("create table boat(id serial primary key, name text unique not null, len numeric(6,2), tags text[], extra jsonb, seen timestamptz, u uuid); create type mood as enum('up','down'); create table trip(id serial primary key, boat int references boat, m mood, span interval)")
        await c.set_type_codec('jsonb',encoder=json.dumps,decoder=json.loads,schema='pg_catalog')
        for n in range(4): out.append(await c.fetchval("insert into boat(name,len,tags,extra,seen,u) values($1,$2,$3,$4,$5,$6) returning id",f'B{n}',Decimal('1.5')*n,['x',None],{'n':n},dt.datetime(2026,1,1,tzinfo=dt.timezone.utc),uuid.UUID(int=n)))
        await c.executemany("insert into trip(boat,m,span) values($1,$2,$3)",[(i%4+1,'up',dt.timedelta(hours=i)) for i in range(20)])
        async with c.transaction(isolation='repeatable_read'):
            await c.execute("update boat set len=len*2 where id=$1",2)
            try:
                async with c.transaction(): await c.execute("insert into boat(name) values('B0')")
            except asyncpg.UniqueViolationError as e: out.append((e.sqlstate,e.constraint_name))
            async for r in c.cursor("select id,m,span from trip where id<$1 order by id",4): out.append(tuple(r))
        st=await c.prepare("select * from boat where id=$1"); out.append(dict(await st.fetchrow(2))); out.append([a.name for a in st.get_attributes()])
        out.append(await c.copy_records_to_table('trip',records=[(1,'down'),(2,'down')],columns=['boat','m']))
        out.append(await c.fetch("select m::text,count(*) from trip group by 1 order by 1"))
    async def add(i):
        async with p.acquire() as c:
            async with c.transaction(): await c.execute("update boat set len=coalesce(len,0)+1 where id=1")
    await asyncio.gather(*(add(i) for i in range(20)))
    out.append(await p.fetchval("select len from boat where id=1"))
    await p.close()
asyncio.run(main())
for o in out: print(o)
