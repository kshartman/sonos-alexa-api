# Release Notes - v1.8.3

**Release Date**: 2026-12-28

## Security release: upgrade now

This release fixes ways to use the API or read its files without the password. All
earlier versions with these features are affected. Upgrade, especially if the API can be
reached from outside your home network.

After upgrading, **change the credentials stored in your configuration**: the API
password, Pandora password, Spotify client secret and refresh token, and any TTS keys.
Earlier versions could expose them.

## Fixed

- **Authentication bypass**: the client address was taken from headers the caller
  controls, so a forged `X-Forwarded-For` or `X-Real-IP` could skip the password.
  Forwarding headers are now believed only from trusted proxies.
- **File disclosure**: a crafted `/tts/` request could read files outside the audio cache
  without a password.
- **Secrets in debug output**: `/debug/startup` and `/debug/startup/config` returned
  passwords and tokens. They are now redacted.
- **Open event stream**: `/events` ignored authentication. It now follows the same rules
  as the rest of the API.
- **Network matching**: IPv6 ranges in `trustedNetworks` could match unrelated addresses.
- **Credential check**: passwords containing a colon now work, and comparison is
  constant-time.
- Authentication logs record the resolved client address, not the raw headers.

## New setting

`auth.trustedProxies` / `AUTH_TRUSTED_PROXIES` lists reverse proxies, as IPs or CIDR
ranges. Loopback is always included. See [Reverse proxies](../SETTINGS.md#reverse-proxies).

## Check before upgrading

These apply only if you have set a username and password:

- **Proxy on another host, or Docker bridge mode**: add the proxy or Docker gateway
  address to `AUTH_TRUSTED_PROXIES`. Until you do, every request through it needs a password.
- **Every proxy must send `X-Forwarded-For` or `X-Real-IP`.** For nginx, use
  `proxy_set_header X-Forwarded-For $remote_addr;`.
- **Requests to `localhost` now need a password**, including the bundled scripts. Use the
  server's LAN address instead if it is in `AUTH_TRUSTED_NETWORKS`. `/health` stays open.
- **`/events` clients** outside your trusted networks must send credentials.

## Development

`npm run test:unit` now fails when a test fails.
