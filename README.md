# InstaSave

Descargador local de **videos, reels, IGTV y fotos de Instagram** con una interfaz web. Pegas el enlace y listo: no hay servidores de terceros, todo se ejecuta en tu ordenador.

![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white)
![Sin dependencias](https://img.shields.io/badge/dependencias-0-blue)
![Licencia](https://img.shields.io/badge/uso-personal-lightgrey)

## Características

- Reels, publicaciones, IGTV y **carruseles** (descarga por elemento individual).
- Fotos también, no solo video.
- **Solo audio (MP3)** con un clic.
- Selector de calidad: mejor / 1080p / 720p / 480p.
- Progreso en vivo (velocidad, ETA) y botón de cancelar.
- Biblioteca de descargas: reproducir, descargar, mostrar en carpeta o borrar.
- Pegado rápido del enlace del portapapeles.
- Motor `yt-dlp` que se **descarga y actualiza solo**; usa `ffmpeg` si está en el PATH.

## Requisitos

- [Node.js](https://nodejs.org) 18 o superior.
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
node server.js
```

Luego abre <http://127.0.0.1:4321>.

1. Pega el enlace, por ejemplo `https://www.instagram.com/reel/XXXXXXX/`.
2. Pulsa **Analizar**.
3. Pulsa **Descargar video** (o **Solo audio**).

Los archivos quedan en la carpeta `descargas/`.

## Si Instagram pide iniciar sesión

Instagram bloquea la mayoría del contenido para visitantes sin sesión. La solución es usar las cookies de tu navegador:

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
| `POST` | `/api/cookies` | Guarda un `cookies.txt` |
| `POST` | `/api/update` | Actualiza `yt-dlp` |

El servidor escucha **solo en `127.0.0.1`** y únicamente acepta enlaces de Instagram.

## Aviso

Este proyecto es para uso personal y educativo. Descarga solo contenido propio o para el que tengas permiso, y respeta los derechos de autor y las condiciones de uso de Instagram. Los autores no se responsabilizan del uso que se le dé.
