# Velocímetro GPS + RPM

Aplicación web en HTML, CSS y JavaScript vanilla (sin frameworks ni dependencias)
que muestra, como el tablero de un coche:

- **Velocidad (km/h)** desde el GPS del dispositivo.
- **Revoluciones por minuto (rpm)** estimadas desde el micrófono: cada segundo se
  analiza el espectro del sonido, se toma la frecuencia con más volumen y se
  convierte a rpm.
- **Nivel todoterreno** (opcional, botón con icono de nivel): inclinación del
  vehículo desde el sensor de orientación, burbuja con anillos de 10/20/30° y
  grados de balanceo (↔) y cabeceo (↕). Doble toque o doble clic sobre el
  nivel pone a cero la posición actual, se monte el móvil como se monte; el
  cero se guarda en el navegador. También aparece en modo espejo HUD.

En ambos casos se toma **una muestra cada segundo** y el valor mostrado es la
**media de las últimas 3 muestras**, para suavizar los saltos.

## Versiones de visualización

- **Analógica** (por defecto): dos relojes tipo tablero de coche, con aguja y
  lectura numérica pequeña.
- **Digital**: botón con icono **«123»** — velocidad (km/h) y rpm en números
  muy grandes, sin relojes. El botón pasa a mostrar un icono de reloj
  (versión analógica) para volver.
- **Espejo / HUD parabrisas**: botón con icono de **espejo** —
  invierte horizontalmente la pantalla (`transform: scaleX(-1)`) con fondo negro
  y dígitos grandes y brillantes, para poner el móvil sobre el salpicadero de
  noche y ver los números reflejados del derecho en el parabrisas. El mismo
  botón vuelve a la vista normal.

La pantalla no lleva textos explicativos: todos los controles son botones con
icono (▶ iniciar, ■ detener, matraz = demo, «123»/reloj = digital/analógica,
espejo = HUD, nivel = **inclinación todoterreno**, esquinas = **pantalla completa**, que entra y sale con el mismo
botón; deslizadores = calibración de pulsos por vuelta). Cada botón lleva
`aria-label`/`title` con su nombre para accesibilidad.

## Cómo probarla

Los permisos de GPS y micrófono solo se conceden en **HTTPS** o en `localhost`.

### Opción A: GitHub Pages (recomendada para el móvil)

1. En el repositorio: **Settings → Pages → Build and deployment → Deploy from a
   branch**, rama `main`, carpeta `/ (root)`, y **Save**.
2. Al cabo de un minuto la app estará en
   `https://<usuario>.github.io/<repositorio>/`.
3. Abre esa dirección en el móvil, pulsa el botón **▶** y
   acepta ambos permisos.

### Opción B: en tu ordenador

```bash
git clone https://github.com/<usuario>/<repositorio>.git
cd <repositorio>
python3 -m http.server 8000
```

Abre `http://localhost:8000` en el navegador y pulsa el botón ▶.

### Sin sensores: modo demo

El botón del **matraz** (demo) simula velocidad y frecuencia con el mismo
muestreo de 1 s y la misma media de 3, para ver el tablero en movimiento sin dar
ningún permiso.

## Cómo calcula cada valor

### Velocidad

- `navigator.geolocation.watchPosition` con alta precisión sigue la posición.
- Cada segundo se toma una muestra: si el GPS da velocidad (`coords.speed`, en
  m/s) se usa directamente; si no, se calcula por la distancia (haversine) entre
  la posición de esta muestra y la de la anterior.
- Se muestra la media de las últimas 3 muestras, en km/h.

### Revoluciones

- `getUserMedia` abre el micrófono sin cancelación de eco, supresión de ruido ni
  ganancia automática, para no deformar el sonido del motor.
- El sonido pasa antes por un filtro paso banda de 500 a 7000 Hz (paso alto a
  500 Hz y paso bajo a 7000 Hz): fuera de esa banda no llega al analizador.
- Un `AnalyserNode` (FFT de 8192) da el espectro; cada segundo se busca el bin con
  más volumen entre 500 y 7000 Hz, con interpolación parabólica entre bins vecinos.
  Por debajo de −75 dB se considera silencio y la muestra vale 0 Hz.
- Se hace la media de las últimas 3 frecuencias y se convierte:
  `rpm = Hz × 60 ÷ pulsos por vuelta`.

El selector junto al icono de **deslizadores** (pulsos de sonido por vuelta) calibra la conversión: en un motor
de 4 tiempos las explosiones por vuelta son `cilindros ÷ 2` (p. ej. 2 en un
4 cilindros), pero el micrófono puede captar la frecuencia fundamental de giro
(1 pulso por vuelta) o un armónico. Si las rpm salen el doble o la mitad de lo
esperado, cambia este valor.

> Es una **estimación acústica**, no una lectura del motor: el ruido ambiente, la
> música, el viento o un armónico dominante pueden desplazarla. Acerca el móvil al
> motor y evita otros sonidos fuertes.

## Estructura

| Archivo | Qué es |
|---|---|
| `index.html` | Estructura del tablero (relojes, versión digital, HUD espejo, controles y muestras). |
| `styles.css` | Estilos del tablero. |
| `app.js` | Muestreo GPS/micrófono, medias, conversión a rpm y agujas. |
| `tests/app.test.js` | Pruebas de la lógica sin sensores. |

## Pruebas

```bash
node tests/app.test.js
```

Comprueban la media de 3 muestras, la distancia/velocidad GPS, la detección de la
frecuencia dominante en un espectro sintético, la conversión Hz → rpm y el ángulo
de las agujas. El GPS y el micrófono reales solo se pueden probar en un dispositivo.
