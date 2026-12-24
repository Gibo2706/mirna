const encodeAsset = (buffer, mediaType) =>
  `data:${mediaType};base64,${Buffer.from(buffer).toString('base64')}`;

const phone = ({ source, className = '' }) => `
  <figure class="phone ${className}">
    <div class="speaker" aria-hidden="true"></div>
    <img src="${source}" alt="" />
  </figure>
`;

const baseStyles = `
  * { box-sizing: border-box; }
  html, body { width: 100%; height: 100%; margin: 0; }
  body {
    overflow: hidden;
    font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    text-rendering: geometricPrecision;
  }
  .canvas { position: relative; width: 100%; height: 100%; overflow: hidden; }
  .phone {
    position: absolute;
    margin: 0;
    overflow: hidden;
    border: 12px solid #272d29;
    border-radius: 42px;
    background: #101311;
    box-shadow: 0 30px 80px rgb(0 0 0 / 0.28);
  }
  .phone img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .speaker {
    position: absolute;
    z-index: 2;
    top: 8px;
    left: 50%;
    width: 52px;
    height: 5px;
    transform: translateX(-50%);
    border-radius: 999px;
    background: rgb(243 245 242 / 0.22);
  }
`;

export const createHeroMarkup = ({ icon, home, forecast }) => {
  const iconSource = encodeAsset(icon, 'image/svg+xml');
  const homeSource = encodeAsset(home, 'image/png');
  const forecastSource = encodeAsset(forecast, 'image/png');

  return `<!doctype html>
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <style>
        ${baseStyles}
        .canvas { background: #101311; color: #f3f5f2; }
        .rail { position: absolute; inset: 0 auto 0 0; width: 18px; background: #64b792; }
        .copy { position: absolute; z-index: 3; top: 136px; left: 104px; width: 600px; }
        .brand { display: flex; align-items: center; gap: 22px; }
        .brand img { width: 82px; height: 82px; border-radius: 22px; }
        .brand strong { font-size: 68px; letter-spacing: -0.055em; }
        h1 { margin: 64px 0 0; max-width: 570px; font-size: 66px; line-height: 1.02; letter-spacing: -0.055em; }
        .detail { margin: 30px 0 0; max-width: 510px; color: #aeb8b1; font-size: 22px; line-height: 1.55; }
        .signal {
          display: inline-flex;
          align-items: center;
          gap: 12px;
          margin-top: 34px;
          padding: 12px 17px;
          border: 1px solid #334039;
          border-radius: 999px;
          color: #c7d1ca;
          font-size: 16px;
          font-weight: 700;
          letter-spacing: 0.02em;
        }
        .signal::before { content: ""; width: 9px; height: 9px; border-radius: 50%; background: #64b792; }
        .stage {
          position: absolute;
          top: 70px;
          right: 62px;
          width: 790px;
          height: 790px;
          border: 1px solid #27302b;
          border-radius: 52px;
          background: #151916;
        }
        .stage::before, .stage::after {
          content: "";
          position: absolute;
          background: #232a26;
        }
        .stage::before { inset: 50% 0 auto; height: 1px; }
        .stage::after { inset: 0 auto 0 50%; width: 1px; }
        .home { top: 42px; left: 46px; width: 342px; height: 740px; transform: rotate(-2deg); }
        .forecast { top: 42px; right: 46px; width: 342px; height: 740px; transform: rotate(2deg); }
      </style>
    </head>
    <body>
      <main class="canvas">
        <div class="rail" aria-hidden="true"></div>
        <section class="copy">
          <div class="brand"><img src="${iconSource}" alt="" /><strong>Mirna</strong></div>
          <h1>Know what is left to spend this month.</h1>
          <p class="detail">A personal finance app for planning the month and recording what happened. Data stays on your device unless you turn on encrypted sync.</p>
          <p class="signal">Local-first · Offline-ready</p>
        </section>
        <section class="stage">
          ${phone({ source: homeSource, className: 'home' })}
          ${phone({ source: forecastSource, className: 'forecast' })}
        </section>
      </main>
    </body>
  </html>`;
};

export const createSocialPreviewMarkup = ({ icon, home, forecast }) => {
  const iconSource = encodeAsset(icon, 'image/svg+xml');
  const homeSource = encodeAsset(home, 'image/png');
  const forecastSource = encodeAsset(forecast, 'image/png');

  return `<!doctype html>
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <style>
        ${baseStyles}
        .canvas { background: #101311; color: #f3f5f2; }
        .copy { position: absolute; top: 96px; left: 82px; width: 600px; }
        .brand { display: flex; align-items: center; gap: 18px; }
        .brand img { width: 68px; height: 68px; border-radius: 18px; }
        .brand strong { font-size: 57px; letter-spacing: -0.05em; }
        h1 { margin: 46px 0 0; font-size: 48px; line-height: 1.06; letter-spacing: -0.045em; }
        .local { display: flex; align-items: center; gap: 10px; margin-top: 34px; color: #b8c2bb; font-size: 18px; font-weight: 700; }
        .local::before { content: ""; width: 10px; height: 10px; border-radius: 50%; background: #64b792; }
        .stage { position: absolute; inset: 34px 36px 34px auto; width: 540px; border: 1px solid #29312d; border-radius: 38px; background: #151916; }
        .home { top: 42px; left: 24px; width: 232px; height: 488px; transform: rotate(-2deg); border-width: 9px; border-radius: 31px; }
        .forecast { top: 42px; right: 24px; width: 232px; height: 488px; transform: rotate(2deg); border-width: 9px; border-radius: 31px; }
      </style>
    </head>
    <body>
      <main class="canvas">
        <section class="copy">
          <div class="brand"><img src="${iconSource}" alt="" /><strong>Mirna</strong></div>
          <h1>Monthly money planning, kept on your device.</h1>
          <p class="local">Local-first · Offline PWA</p>
        </section>
        <section class="stage">
          ${phone({ source: homeSource, className: 'home' })}
          ${phone({ source: forecastSource, className: 'forecast' })}
        </section>
      </main>
    </body>
  </html>`;
};
