import sys, datetime as dt, enum, uuid
from decimal import Decimal
from typing import Optional
from sqlalchemy import create_engine, String, ForeignKey, Numeric, select, func, update, delete, insert, inspect, text, event, Enum, DateTime, Uuid
from sqlalchemy.dialects.postgresql import insert as pginsert, JSONB, ARRAY
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship, Session, selectinload, joinedload
class Base(DeclarativeBase): pass
class Mood(enum.Enum): up='up'; down='down'
class Boat(Base):
    __tablename__='boat'; id: Mapped[int]=mapped_column(primary_key=True); name: Mapped[str]=mapped_column(String(40),unique=True)
    len: Mapped[Optional[Decimal]]=mapped_column(Numeric(6,2)); extra: Mapped[Optional[dict]]=mapped_column(JSONB); tags: Mapped[Optional[list[str]]]=mapped_column(ARRAY(String))
    mood: Mapped[Mood]=mapped_column(Enum(Mood),default=Mood.up); made: Mapped[dt.datetime]=mapped_column(DateTime(timezone=True),server_default=func.now()); version: Mapped[int]=mapped_column(default=1)
    trips: Mapped[list['Trip']]=relationship(back_populates='boat',cascade='all, delete-orphan',order_by='Trip.no')
    __mapper_args__={'version_id_col':version}
class Trip(Base):
    __tablename__='trip'; id: Mapped[uuid.UUID]=mapped_column(Uuid,primary_key=True); no: Mapped[int]; crew: Mapped[int]; boat_id: Mapped[int]=mapped_column(ForeignKey('boat.id')); boat: Mapped[Boat]=relationship(back_populates='trips')
out=[]
drv=sys.argv[1]; url='postgresql+%s:'%drv+sys.argv[2].split(':',1)[1]
e=create_engine(url,connect_args={'application_name':'sqla'})
Base.metadata.create_all(e); Base.metadata.create_all(e)
n=0
def trip(crew):
    global n; n+=1; return Trip(id=uuid.UUID(int=n),no=n,crew=crew)
with Session(e) as s:
    s.add_all([Boat(name=f'B{i}',len=Decimal(i)+Decimal('.5'),extra={'n':[i]},tags=['a',str(i)],trips=[trip(j) for j in range(i)]) for i in range(6)]); s.commit()
    b=s.scalars(select(Boat).where(Boat.name=='B3').options(selectinload(Boat.trips))).one(); out.append([t.crew for t in b.trips])
    b.len=None; b.mood=Mood.down; b.extra={**b.extra,'z':1}; b.trips.pop(0); s.commit(); out.append((b.version,len(b.trips),b.mood))
    try:
        with s.begin_nested(): s.add(Boat(name='B1')); s.flush()
    except Exception as x: out.append(type(x).__name__)
    s.commit()
    r=s.execute(pginsert(Boat).values([{'name':'B1','mood':Mood.up,'version':1},{'name':'N','mood':Mood.up,'version':1}]).on_conflict_do_update(index_elements=['name'],set_={'len':77}).returning(Boat.name,Boat.len)); out.append(sorted(map(str,r))); s.commit()
    s.execute(insert(Trip),[{'id':uuid.UUID(int=100+i),'no':100+i,'crew':i,'boat_id':1} for i in range(1500)]); s.commit()
    out.append(s.execute(update(Trip).where(Trip.boat_id==1).values(crew=Trip.crew+1)).rowcount); s.commit()
    out.append(s.execute(select(Boat.name,func.count(Trip.id),func.sum(Trip.crew)).join(Boat.trips,isouter=True).group_by(Boat.name).order_by(Boat.name)).all())
    out.append(s.scalars(select(Boat).with_for_update().where(Boat.id==2)).one().name); s.rollback()
    s.delete(s.get(Boat,3)); s.commit(); out.append(s.scalar(select(func.count()).select_from(Trip)))
with e.connect() as c:
    out.append(sum(r[0] for r in c.execution_options(yield_per=100).execute(select(Trip.no).order_by(Trip.no))))
i=inspect(e); out.append([i.get_table_names(),[(c['name'],str(c['type'])) for c in i.get_columns('boat')],i.get_foreign_keys('trip'),i.get_unique_constraints('boat')])
with e.begin() as c: c.execute(text("alter table boat add column flag text default 'NL'")); 
with e.begin() as c: c.execute(text("update boat set flag='AE' where name='N'")); out.append(c.execute(text("select name,flag from boat order by id")).all())
with e.connect().execution_options(isolation_level='SERIALIZABLE') as c: c.execute(text("update boat set flag='X' where id=1")); c.commit()
for o in out: print(o)
