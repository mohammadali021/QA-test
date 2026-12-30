from django.conf import settings
from django.core.management.base import BaseCommand
from django.contrib.auth.models import User


class Command(BaseCommand):
    help = "ایجاد/همگام‌سازی کاربر ادمین پیش‌فرض سامانه بلوط از متغیرهای محیطی"

    def handle(self, *args, **options):
        username = settings.ADMIN_USERNAME
        password = settings.ADMIN_PASSWORD
        user = User.objects.filter(username=username).first()
        if user is None:
            User.objects.create_user(username=username, password=password, is_staff=True)
            self.stdout.write(self.style.SUCCESS(f"کاربر '{username}' ایجاد شد"))
            return

        changed = False
        if not user.check_password(password):
            user.set_password(password)
            changed = True
        if not user.is_staff:
            user.is_staff = True
            changed = True
        if not user.is_active:
            user.is_active = True
            changed = True
        if changed:
            user.save()
            self.stdout.write(
                self.style.SUCCESS(f"کاربر '{username}' با تنظیمات .env همگام شد (پسورد/دسترسی)")
            )
        else:
            self.stdout.write(self.style.WARNING(f"کاربر '{username}' از قبل با .env هم‌خوان است"))
