"""SMTP outbound email sender for optional account email verification and admin diagnostics."""

from __future__ import annotations

import smtplib
import time
from email.message import EmailMessage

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
    ) -> tuple[bool, str | None]:
        if not self.is_configured(settings):
            return False, "smtp_not_configured"
        site_name = _sanitize_header(settings.site_name or "OnCue") or "OnCue"
        body = (
            f"你好，{display_name}：\n\n"
            f"请点击以下链接完成 {site_name} 账号邮箱绑定验证（24 小时内有效）：\n"
            f"{verification_url}\n\n"
            f"如无法直接点击链接，可在验证页输入令牌：\n{raw_token}\n\n"
            "若非本人操作，请忽略此邮件。\n"
        )
        try:
            self._deliver(
                settings,
                to_email=to_email,
                subject=f"[{site_name}] 请验证你的绑定邮箱",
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
    ) -> tuple[bool, str | None]:
        if not self.is_configured(settings):
            return False, "smtp_not_configured"
        site_name = _sanitize_header(settings.site_name or "OnCue") or "OnCue"
        body = (
            f"你好，{display_name}：\n\n"
            f"我们收到了你重置 {site_name} 登录密码的请求。请点击以下链接设置新密码（1 小时内有效）：\n"
            f"{reset_url}\n\n"
            f"如无法直接点击链接，可在重设密码页输入令牌：\n{raw_token}\n\n"
            "若非本人操作，请忽略此邮件，你的原密码将继续保持有效。\n"
        )
        try:
            self._deliver(
                settings,
                to_email=to_email,
                subject=f"[{site_name}] 重置登录密码指引",
                body_text=body,
            )
            return True, None
        except Exception as exc:  # noqa: BLE001
            return False, str(exc)

    def send_test_email(self, settings: InstanceSettings, *, to_email: str) -> int:
        site_name = _sanitize_header(settings.site_name or "OnCue") or "OnCue"
        return self._deliver(
            settings,
            to_email=to_email,
            subject=f"[{site_name}] SMTP 邮件连通性测试",
            body_text=f"如果你收到了这封邮件，说明 {site_name} 实例后台的 SMTP 邮件配置工作正常。\n",
        )
