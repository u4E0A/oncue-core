"""SMTP outbound email sender for optional account email verification and admin diagnostics."""

from __future__ import annotations

import smtplib
import time
from email.message import EmailMessage

from oncue.domain.i18n import resolve_locale, t
from oncue.domain.models import InstanceSettings
from oncue.infra.security import FernetSecretCipher


def _sanitize_header(value: str) -> str:
    return value.replace("\r", " ").replace("\n", " ").strip()


class SmtpEmailSender:
    """Real stdlib SMTP client with zero mock fallbacks."""

    def __init__(self, cipher: FernetSecretCipher) -> None:
        self._cipher = cipher

    @staticmethod
    def is_configured(settings: InstanceSettings) -> bool:
        return bool(settings.smtp_host.strip() and settings.smtp_from.strip())

    def _deliver(
        self,
        settings: InstanceSettings,
        *,
        to_email: str,
        subject: str,
        body_text: str,
        timeout_seconds: float = 10.0,
    ) -> int:
        host = settings.smtp_host.strip()
        from_addr = _sanitize_header(settings.smtp_from)
        to_clean = _sanitize_header(to_email)
        if not host or not from_addr:
            raise RuntimeError("SMTP host or sender address is not configured.")

        msg = EmailMessage()
        msg["Subject"] = _sanitize_header(subject)
        msg["From"] = from_addr
        msg["To"] = to_clean
        msg.set_content(body_text)

        t0 = time.monotonic()
        username = settings.smtp_username.strip()
        password = self._cipher.decrypt(settings.smtp_password_encrypted)
        if settings.smtp_port == 465:
            with smtplib.SMTP_SSL(host=host, port=settings.smtp_port, timeout=timeout_seconds) as client:
                if username:
                    client.login(username, password)
                client.send_message(msg)
        else:
            with smtplib.SMTP(host=host, port=settings.smtp_port, timeout=timeout_seconds) as client:
                if settings.smtp_use_tls:
                    client.starttls()
                if username:
                    client.login(username, password)
                client.send_message(msg)
        return int((time.monotonic() - t0) * 1000)

    def send_verification_email(
        self,
        settings: InstanceSettings,
        *,
        to_email: str,
        display_name: str,
        verification_url: str,
        raw_token: str,
        locale: str | None = None,
    ) -> tuple[bool, str | None]:
        if not self.is_configured(settings):
            return False, "smtp_not_configured"
        site_name = _sanitize_header(settings.site_name or "OnCue") or "OnCue"
        loc = resolve_locale(locale, settings.default_locale)
        body = t(
            "email.tpl.verify.body",
            locale=loc,
            display_name=display_name,
            site_name=site_name,
            url=verification_url,
            token=raw_token,
        )
        try:
            self._deliver(
                settings,
                to_email=to_email,
                subject=t("email.tpl.verify.subject", locale=loc, site_name=site_name),
                body_text=body,
            )
            return True, None
        except Exception as exc:  # noqa: BLE001
            return False, str(exc)

    def send_password_reset_email(
        self,
        settings: InstanceSettings,
        *,
        to_email: str,
        display_name: str,
        reset_url: str,
        raw_token: str,
        locale: str | None = None,
    ) -> tuple[bool, str | None]:
        if not self.is_configured(settings):
            return False, "smtp_not_configured"
        site_name = _sanitize_header(settings.site_name or "OnCue") or "OnCue"
        loc = resolve_locale(locale, settings.default_locale)
        body = t(
            "email.tpl.reset.body",
            locale=loc,
            display_name=display_name,
            site_name=site_name,
            url=reset_url,
            token=raw_token,
        )
        try:
            self._deliver(
                settings,
                to_email=to_email,
                subject=t("email.tpl.reset.subject", locale=loc, site_name=site_name),
                body_text=body,
            )
            return True, None
        except Exception as exc:  # noqa: BLE001
            return False, str(exc)

    def send_test_email(
        self,
        settings: InstanceSettings,
        *,
        to_email: str,
        locale: str | None = None,
    ) -> int:
        site_name = _sanitize_header(settings.site_name or "OnCue") or "OnCue"
        loc = resolve_locale(locale, settings.default_locale)
        return self._deliver(
            settings,
            to_email=to_email,
            subject=t("email.tpl.test.subject", locale=loc, site_name=site_name),
            body_text=t("email.tpl.test.body", locale=loc, site_name=site_name),
        )
