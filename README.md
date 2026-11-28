# InstaSave

Interfaz web en español para analizar enlaces de Instagram y guardar videos, reels, fotos y audio. InstaSave funciona en tu equipo y también ofrece un modo para alojarlo con Docker.

[![CI](https://github.com/danielfernandezb/instasave/actions/workflows/ci.yml/badge.svg)](https://github.com/danielfernandezb/instasave/actions/workflows/ci.yml)

## Características

- Reels, publicaciones, IGTV y **carruseles** (descarga por elemento individual).
- Fotos también, no solo video.
- **Solo audio (MP3)** con un clic.
- Selector de calidad: mejor / 1080p / 720p / 480p.
- Progreso en vivo (velocidad, ETA) y botón de cancelar.
- Biblioteca de descargas: reproducir, descargar, mostrar en carpeta o borrar.
- Pegado rápido del enlace del portapapeles.
- Instalación automática de `yt-dlp` si no está disponible y actualización manual desde Ajustes en modo local.

## Requisitos

- [Node.js](https://nodejs.org) 18 o superior. Las pruebas de CI cubren las versiones 22 y 24.
- `ffmpeg` en el PATH *(opcional: solo para MP3 y para unir video + audio)*.
- Conexión a internet la primera vez, para bajar `yt-dlp`.

## Uso

### Windows

```bat
git clone https://github.com/danielfernandezb/instasave.git
cd instasave
```

Doble clic en **`Iniciar InstaSave.bat`**. Se abre el navegador en <http://127.0.0.1:4321>.

### macOS / Linux

```bash
git clone https://github.com/danielfernandezb/instasave.git
cd instasave
npm start
```

Luego abre <http://127.0.0.1:4321>.

1. Pega el enlace, por ejemplo `https://www.instagram.com/reel/XXXXXXX/`.
2. Pulsa **Analizar**.
3. Pulsa **Descargar video** (o **Solo audio**).

Los archivos quedan en la carpeta `descargas/`.

## Si Instagram pide iniciar sesión

Si Instagram exige iniciar sesión, puedes usar las cookies de tu navegador en modo local.

1. Abre **Ajustes** en la app.
2. En **Cookies de sesión** elige el navegador donde tengas la sesión de Instagram iniciada.
   - **Firefox** es el más fiable.
   - En **Chrome/Edge** recientes, Windows bloquea la extracción de cookies (App-Bound Encryption); si falla, usa Firefox o el método del archivo.
3. Vuelve a analizar el enlace.

### Alternativa: `cookies.txt`

1. Instala una extensión tipo **Get cookies.txt LOCALLY**.
2. Entra en `instagram.com` con tu cuenta y exporta las cookies del sitio.
3. En Ajustes elige **Archivo cookies.txt** y cárgalo.

> `cookies.txt` está en `.gitignore`: contiene tu sesión, nunca debe subirse a un repositorio.

## Ejecutar con Docker

```bash
docker compose up --build
```

Abre <http://localhost:8080>. Docker y la configuración de Render ejecutan el servidor en modo público. Cada navegador tiene una biblioteca propia y los archivos descargados se eliminan, por defecto, a las 3 horas. Las opciones de sesión de Instagram están reservadas al modo local. El contenido que exige iniciar sesión puede quedar inaccesible desde el servicio alojado.

| Variable | Valor por defecto | Uso |
| --- | --- | --- |
| `PUBLIC_MODE` | `0` local, `1` en Docker | Activa bibliotecas por sesión y restringe las operaciones locales. |
| `HOST` | `127.0.0.1` local, `0.0.0.0` público | Dirección de escucha. |
| `PORT` | `4321` local, `8080` en Docker | Puerto HTTP. |
| `FILE_TTL_HOURS` | `0` local, `3` público | Horas de retención. Usa `0` para conservar los archivos. |
| `MAX_CONCURRENT_JOBS` | `4` local, `2` público | Límite simultáneo de descargas y, por separado, de análisis. |
| `RATE_LIMIT_PER_MIN` | `120` local, `12` público | Peticiones de análisis, descarga y miniatura por minuto y dirección de conexión. Detrás de un proxy, sus visitantes pueden compartir el límite. |
| `YTDLP_PATH` | Automático | Ruta a una instalación propia de `yt-dlp`. |

## Desarrollo

```bash
npm run check
npm test
```

Las pruebas HTTP arrancan un servidor en un puerto temporal y se ejecutan sin contactar a Instagram. Para informar un fallo, indica el sistema operativo, la versión de Node.js y los pasos para reproducirlo. Elimina las cookies y cualquier dato personal de los registros que compartas.

## Estructura

```
server.js              Servidor HTTP (Node puro, sin dependencias) + API
public/index.html      Interfaz
public/styles.css      Estilos
public/app.js          Lógica del cliente
Iniciar InstaSave.bat  Lanzador para Windows
bin/yt-dlp.exe         Motor (se descarga solo, ignorado por git)
descargas/             Archivos descargados (ignorado por git)
```

### API

| Método | Ruta | Descripción |
| --- | --- | --- |
| `GET` | `/api/status` | Estado del motor y de ffmpeg |
| `POST` | `/api/info` | Metadatos de un enlace de Instagram |
| `POST` | `/api/download` | Inicia una descarga y devuelve un `id` |
| `GET` | `/api/job/:id` | Progreso de la descarga |
| `POST` | `/api/job/:id/cancel` | Cancela la descarga |
| `GET` | `/api/library` | Archivos en `descargas/` |
| `POST` | `/api/cookies` | Guarda un `cookies.txt` en modo local |
| `POST` | `/api/update` | Actualiza `yt-dlp` en modo local |

## Aviso

Este proyecto es para uso personal y educativo. Descarga solo contenido propio o para el que tengas permiso, y respeta los derechos de autor y las condiciones de uso de Instagram. Los autores no se responsabilizan del uso que se le dé.
