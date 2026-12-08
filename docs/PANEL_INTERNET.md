# Exponer el panel a Internet — guía de implementación futura

**Estado actual (v9.0.0): el panel es solo interno.**

- En bare-metal/Termux escucha en `127.0.0.1:3000` por defecto (`PANEL_HOST`).
- En Docker, Compose y `deploy.sh` publican el puerto solo en `127.0.0.1`
  (`PANEL_BIND`), aunque el contenedor escuche en `0.0.0.0` para que el mapeo
  funcione.
- Todo `/api` exige `PANEL_WEBHOOK_TOKEN` salvo `/api/health`; si no hay token
  configurado, las peticiones se rechazan (falla cerrado).
- CORS es same-origin salvo que se configure `PANEL_ALLOWED_ORIGINS`.
- No hay TLS: el panel habla HTTP en claro dentro de la máquina.

Esta guía describe lo que falta **antes** de abrirlo a Internet. No es una
instrucción para hacerlo hoy.

---

## 1. Preferir acceso privado antes que público

La opción más segura es no publicar el panel y acceder por un canal privado:

- **SSH tunnel:** `ssh -L 3000:127.0.0.1:3000 usuario@servidor` y abrir
  `http://localhost:3000`.
- **Tailscale / WireGuard:** el panel sigue en loopback y se accede por la IP
  privada de la VPN.
- **Cloudflare Tunnel / ngrok con allow-list:** útil para demos, pero añade un
  tercero en el camino; exige token fuerte y revisión de logs.

Si cualquiera de estas opciones sirve, **no hagas el despliegue público**.

## 2. Reverse proxy con TLS (si de verdad debe ser público)

Nunca expongas Node/Express directamente. El proxy termina TLS y reenvía a
`127.0.0.1:3000`:

```caddy
# Caddy: TLS automático con Let's Encrypt
panel.example.com {
    encode zstd gzip
    reverse_proxy 127.0.0.1:3000
}
```

```nginx
# Nginx
server {
    listen 443 ssl http2;
    server_name panel.example.com;

    ssl_certificate     /etc/letsencrypt/live/panel.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/panel.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Checklist del proxy:

- [ ] Redirigir HTTP (80) a HTTPS (443).
- [ ] HSTS, CSP y `X-Content-Type-Options` en el proxy (helmet ya cubre parte
      en la app, pero el proxy debe reforzarlo).
- [ ] `proxy_set_header X-Forwarded-*` y `PANEL_TRUST_PROXY=1` para que el rate
      limit use la IP real y no la del proxy. Nunca `true` en producción sin
      proxy: permitiría falsear `X-Forwarded-For`.
- [ ] Timeouts y límite de tamaño de request.
- [ ] Ocultar `/api/health` al exterior si no lo necesita el monitor público.

## 3. Firewall y superficie de exposición

- [ ] Abrir solo 80/443 en el firewall del host.
- [ ] Verificar que 3000 **no** sea accesible desde fuera:
      `nmap -p 3000 <ip-pública>` debe dar `closed`/`filtered`.
- [ ] Si se usa Docker, publicar `127.0.0.1:3000:3000` (nunca `3000:3000`).
- [ ] Deshabilitar IPv6 pública si no se controla.

## 4. Endurecer la autenticación

- [ ] Token de al menos 32 bytes aleatorios (`openssl rand -hex 32`), guardado
      en un gestor de secretos y rotado periódicamente.
- [ ] Enviar el token solo por cabecera `x-api-token`; **eliminar el soporte de
      `?token=`** antes de exponerlo (hoy se acepta para pruebas manuales y
      puede quedar en logs e historiales).
- [ ] Considerar un login real (sesión firmada, OIDC o basic auth del proxy)
      en lugar de un token estático compartido.
- [ ] El dashboard guarda el token en `localStorage`: cualquier XSS lo expone.
      Migrar a cookie `HttpOnly`/`Secure`/`SameSite=Strict` o a sesión de proxy.
- [ ] Rate limit específico para intentos fallidos de token y bloqueo temporal.

## 5. CORS y CSRF

- [ ] `PANEL_ALLOWED_ORIGINS` con el dominio exacto; nunca `*`.
- [ ] Revisar que los endpoints mutantes exijan el token (hoy sí) y añadir
      protección CSRF si se pasa a cookies.

## 6. Observabilidad y respuesta

- [ ] Logs de acceso y de `401` sin incluir el token.
- [ ] Alertas por picos de `401`/`429` y por cambios de configuración.
- [ ] fail2ban o WAF delante del proxy.
- [ ] Backups verificados de `orbit_database`/`orbit_storage` antes de cada
      cambio.
- [ ] Plan de rollback: volver a `PANEL_BIND=127.0.0.1` y recargar el proxy.

## 7. Pruebas antes de anunciarlo

- [ ] Escaneo externo (puertos, TLS, headers) desde otra red.
- [ ] Confirmar que `/api/stats` sin token devuelve `401`.
- [ ] Confirmar que un origen no listado no recibe CORS.
- [ ] Probar rotación de token sin tumbar el bot.
- [ ] Revisar que los logs del proxy no guarden query strings con secretos.
- [ ] Carga de referencia antes de exponerlo:

      ```bash
      PANEL_WEBHOOK_TOKEN=... npm run panel:load-test -- \
        --path /api/health --path /api/stats \
        --requests 500 --concurrency 20
      ```

      El script imprime rps y p50/p95/p99 y sale con código 1 si hay fallos o
      respuestas no-2xx. Anotar los números y repetirlos tras cada cambio.

## 8. Cambios de configuración mínimos

```dotenv
# Host que publica Docker/deploy.sh. Solo loopback; el proxy corre en el host.
PANEL_BIND=127.0.0.1
# La app dentro del contenedor sigue escuchando en todas las interfaces.
PANEL_HOST=0.0.0.0
PANEL_WEBHOOK_TOKEN=<token-de-32-bytes>
PANEL_ALLOWED_ORIGINS=https://panel.example.com
```

Con el proxy en el mismo host, `PANEL_BIND=127.0.0.1` es suficiente: el proxy
habla con `127.0.0.1:3000` y el exterior solo ve 80/443.
