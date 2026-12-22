"""Simplified Chinese message catalog for OnCue backend."""

from __future__ import annotations

MESSAGES_ZH_CN: dict[str, str] = {
    "site.default_subtitle": "团队协作与日程协调系统",
    "scope.default_workspace": "默认工作区",
    "scope.my_workspace": "我的工作区",
    "scope.personal_name": "私事",
    "error.request_too_large": "请求体大小超出上限（最大 {max_bytes} 字节）。",
    "error.invalid_content_length": "请求 Content-Length 头格式无效。",
    "error.idempotency_conflict": "重复提交的请求内容与此前不一致，请刷新后重试。",
    "error.validation_failed": "请求参数格式校验未通过。",
    "error.endpoint_not_found": "接口 {path} 不存在。",
    "error.invalid_locale": "不支持的语言标识 '{locale}'，可选值：{supported}。",
    "error.invalid_timezone": "{prefix}：{timezone}",
}
