from django.db import models
class Boat(models.Model):
    name=models.CharField(max_length=40,unique=True); length=models.DecimalField(max_digits=6,decimal_places=2,null=True); extra=models.JSONField(default=dict); made=models.DateTimeField(auto_now_add=True)
    def __str__(self): return self.name
class Trip(models.Model):
    boat=models.ForeignKey(Boat,on_delete=models.CASCADE,related_name='trips'); crew=models.IntegerField(); people=models.ManyToManyField('Person')
class Person(models.Model): name=models.CharField(max_length=40)
