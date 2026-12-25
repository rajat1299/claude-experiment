import os
from urllib.parse import urlparse
u=urlparse(os.environ['DB']); SECRET_KEY='x'; USE_TZ=True; DEFAULT_AUTO_FIELD='django.db.models.BigAutoField'
INSTALLED_APPS=['django.contrib.auth','django.contrib.contenttypes','django.contrib.sessions','django.contrib.admin','django.contrib.messages','shop']
DATABASES={'default':{'ENGINE':'django.db.backends.postgresql','HOST':u.hostname,'PORT':u.port,'USER':u.username,'PASSWORD':u.password,'NAME':u.path[1:],'OPTIONS':{'application_name':'django'}}}
TEMPLATES=[{'BACKEND':'django.template.backends.django.DjangoTemplates','APP_DIRS':True,'OPTIONS':{'context_processors':['django.template.context_processors.request','django.contrib.auth.context_processors.auth','django.contrib.messages.context_processors.messages']}}]
MIDDLEWARE=['django.contrib.sessions.middleware.SessionMiddleware','django.contrib.auth.middleware.AuthenticationMiddleware','django.contrib.messages.middleware.MessageMiddleware']; ROOT_URLCONF='urls'; ALLOWED_HOSTS=['*']
PASSWORD_HASHERS=['django.contrib.auth.hashers.MD5PasswordHasher']
