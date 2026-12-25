import sys, psycopg, uuid, datetime as dt
from decimal import Decimal
from psycopg.types.json import Jsonb
from psycopg.rows import dict_row
out=[]
with psycopg.connect(sys.argv[1], application_name='psy') as c:
    c.execute("create table boat(id serial primary key, name text unique not null, len numeric(6,2), tags text[], extra jsonb, built date, seen timestamptz, u uuid, raw bytea)")
    c.execute("create table trip(id bigint generated always as identity primary key, boat int references boat on delete cascade, crew int, note text)")
    c.commit()
    for n in range(8): # more than 5: prepared by itself
        r=c.execute("insert into boat(name,len,tags,extra,built,seen,u,raw) values(%s,%s,%s,%s,%s,%s,%s,%s) returning id",(f'B{n}',Decimal('7.25')+n,['a','b,"c'],Jsonb({'k':[n,None]}),dt.date(2020,1,n+1),dt.datetime(2026,12,25,n,tzinfo=dt.timezone.utc),uuid.UUID(int=n),bytes([0,n,255]))).fetchone(); out.append(r)
    c.commit()
    with c.cursor() as k:
        k.executemany("insert into trip(boat,crew,note) values(%s,%s,%s) returning id",[(i%8+1,i,None if i%3 else 'x') for i in range(30)],returning=True); 
        ids=[]
        while True:
            ids.append(k.fetchone()); 
            if not k.nextset(): break
        out.append(ids)
    c.commit()
    try:
        with c.transaction():
            c.execute("update boat set len=0")
            with c.transaction():
                c.execute("insert into boat(name) values('B1')")
    except Exception as e: out.append(type(e).__name__)
    with c.transaction():
        c.execute("update boat set len=len+1 where id=1")
        try:
            with c.transaction(): c.execute("insert into boat(name) values('B1')")
        except psycopg.errors.UniqueViolation as e: out.append((e.sqlstate,e.diag.constraint_name))
        out.append(c.execute("select len from boat where id=1 for update").fetchone())
    with c.cursor(row_factory=dict_row) as k: out.append(k.execute("select * from boat order by id limit 2").fetchall())
    with c.cursor(binary=True) as k: out.append(k.execute("select id,len,tags,extra,built,seen,u,raw from boat where id=%s",(3,)).fetchone())
    c.commit()
    with c.cursor(name='srv') as k:
        k.execute("select id,crew from trip order by id"); k.itersize=7; out.append(sum(x[1] for x in k))
    c.commit()
    with c.pipeline():
        a=c.execute("insert into trip(boat,crew) values(%s,%s) returning id",(1,99)); b=c.execute("select count(*) from trip")
        out.append((a.fetchone(),b.fetchone()))
    c.commit()
    with c.cursor() as k:
        with k.copy("copy trip(boat,crew,note) from stdin") as cp:
            for i in range(5): cp.write_row((2,i,'copied'))
        with k.copy("copy (select id,crew from trip where note='copied' order by id) to stdout") as cp: out.append(list(cp.rows()))
    c.commit()
    c.autocommit=True
    out.append(c.execute("insert into boat(name) values('B2') on conflict(name) do update set len=99 returning id,len").fetchone())
    c.execute("delete from boat where id=8"); out.append(c.execute("select count(*),sum(crew) from trip").fetchone())
    out.append(c.execute("select extra->'k'->>0, name from boat where tags @> %s order by id",(['a'],)).fetchall())
import asyncio
async def main():
    async with await psycopg.AsyncConnection.connect(sys.argv[1], application_name='psy async', autocommit=True) as c:
        r=await (await c.execute("update trip set crew=crew+1 where boat=%s returning id",(2,))).fetchall(); out.append(sorted(r))
asyncio.run(main())
import psycopg2, psycopg2.extras
c=psycopg2.connect(sys.argv[1]); k=c.cursor()
psycopg2.extras.execute_values(k,"insert into trip(boat,crew) values %s returning id",[(1,i) for i in range(10)]); out.append(k.fetchall()); c.commit()
k.execute("select max(id) from trip; "); out.append(k.fetchone()); c.rollback(); c.close()
for o in out: print(o)
