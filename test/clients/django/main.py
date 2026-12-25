import os,sys; os.environ['DB']=sys.argv[1]; os.environ['DJANGO_SETTINGS_MODULE']='settings'; sys.path.insert(0,'.')
import django; django.setup()
from django.core.management import call_command
from django.db import transaction, IntegrityError, connection
from django.db.models import F, Count, Sum, Q
from django.test import Client
call_command('makemigrations','shop',verbosity=0); call_command('migrate',verbosity=0)
from shop.models import *
from django.contrib.auth.models import User
out=[]
bs=[Boat.objects.create(name=f'B{i}',length=i,extra={'n':i}) for i in range(5)]; ps=Person.objects.bulk_create([Person(name=n) for n in 'abc']); out.append([p.pk for p in ps])
for i in range(12): t=Trip.objects.create(boat=bs[i%5],crew=i); t.people.set(ps[:i%4])
with transaction.atomic():
    Boat.objects.filter(pk=1).update(length=F('length')+5)
    try:
        with transaction.atomic(): Boat.objects.create(name='B1')
    except IntegrityError: out.append('dup')
    out.append(str(Boat.objects.select_for_update().get(pk=1).length))
out.append(Boat.objects.get_or_create(name='B9',defaults={'length':1})[1]); out.append(Boat.objects.update_or_create(name='B9',defaults={'length':2})[1])
Boat.objects.bulk_create([Boat(name='B9',length=3),Boat(name='B10')],update_conflicts=True,unique_fields=['name'],update_fields=['length'])
out.append(list(Boat.objects.annotate(n=Count('trips'),c=Sum('trips__crew')).order_by('pk').values_list('name','length','n','c')))
out.append(bs[2].delete()); out.append(list(Trip.objects.filter(Q(people__name='a')|Q(crew=11)).distinct().order_by('pk').values_list('pk',flat=True).iterator(chunk_size=3)))
out.append(Boat.objects.filter(extra__n__gte=3).count()); out.append(Boat.objects.in_bulk([1,2]))
User.objects.create_superuser('adm','a@example.com','pw'); c=Client(); out.append(c.login(username='adm',password='pw'))
r=c.post('/admin/shop/boat/1/change/',{'name':'Renamed','length':'12.5','extra':'{}'}); out.append((r.status_code,Boat.objects.get(pk=1).name)); out.append(c.get('/admin/shop/boat/').status_code)
r=c.post('/admin/shop/boat/',{'action':'delete_selected','_selected_action':['2'],'post':'yes'}); out.append((r.status_code,Boat.objects.count()))
from django.contrib.sessions.models import Session; out.append(Session.objects.count())
call_command('flush',interactive=False,verbosity=0); out.append(Boat.objects.count())
for o in out: print(o)
