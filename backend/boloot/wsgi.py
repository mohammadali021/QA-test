import os

from django.core.wsgi import get_wsgi_application

from boloot.env_loader import load_env_file

load_env_file()
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "boloot.settings")

application = get_wsgi_application()
