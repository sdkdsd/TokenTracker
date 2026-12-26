// Locally drawn art for the two MIT poster layouts. A repeatable sky keeps the
// preview and the exported PNG identical, with no external photo or font files.
type Surface = CanvasRenderingContext2D;

function glow(ctx: Surface, x: number, y: number, radius: number, color: string) {
  const light = ctx.createRadialGradient(x, y, 0, x, y, radius);
  light.addColorStop(0, color);
  light.addColorStop(1, color.slice(0, 7) + "00");
  ctx.fillStyle = light;
  ctx.fillRect(x - radius, y - radius, 2 * radius, 2 * radius);
}

function sky(ctx: Surface, flight: boolean) {
  ctx.fillStyle = "#030d20";
  ctx.fillRect(0, 0, 1080, 1350);
  glow(ctx, flight ? 840 : 400, flight ? 365 : 720, 715, "#184d95ff");
  glow(ctx, flight ? 770 : 950, flight ? 275 : 780, 430, "#328bc3af");
  let seed = 0x8ce72b;
  const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < (flight ? 240 : 850); i++) {
    const x = 1080 * random(), y = (flight ? 520 : 1260) * random();
    const size = 0.55 + 2.4 * Math.pow(random(), 4);
    ctx.globalAlpha = 0.2 + random() * 0.75;
    ctx.fillStyle = "#e9f9ff";
    ctx.fillRect(x, y, size, size);
    if (size > 2.8) glow(ctx, x + 1, y + 1, 13, "#9cdeffaa");
  }
  ctx.globalAlpha = 1;
}

function flightPath(ctx: Surface) {
  ctx.save();
  ctx.translate(855, 206);
  ctx.rotate(-0.72);
  const trail = ctx.createLinearGradient(-565, 0, 0, 0);
  trail.addColorStop(0, "#77cdff00");
  trail.addColorStop(0.72, "#77cdffbb");
  trail.addColorStop(1, "#ffaf47");
  ctx.fillStyle = trail;
  ctx.fill(new Path2D("M-520 -64 Q-360 -15 -45 -8 V8 Q-367 46 -520 10Z"));
  ctx.fillStyle = "#c7f4ff";
  ctx.fill(new Path2D("M-185 0L-62 -5V5Z"));
  glow(ctx, -63, 0, 61, "#ffb045fb");
  ctx.fillStyle = "#e28d46";
  ctx.fill(new Path2D("M-50 12L-65 53Q-36 48 -4 15V-15Q-36 -48 -65 -53L-50 -12Z"));
  const hull = ctx.createLinearGradient(0, -21, 0, 21);
  hull.addColorStop(0, "#a4cdec");
  hull.addColorStop(0.28, "#ffffff");
  hull.addColorStop(0.68, "#c2dbed");
  hull.addColorStop(1, "#4579a9");
  ctx.fillStyle = hull;
  ctx.fill(new Path2D("M-54 -14Q20 -35 93 0Q20 35 -54 14Z"));
  ctx.fillStyle = "#ffb560";
  ctx.fill(new Path2D("M47 -15L47 15Q78 8 93 0Q78 -8 47 -15Z"));
  ctx.beginPath();
  ctx.arc(17, 0, 11, 0, Math.PI * 2);
  ctx.fillStyle = "#153d75";
  ctx.fill();
  ctx.strokeStyle = "#6199c8";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.restore();
}

function orbit(ctx: Surface) {
  ctx.save();
  ctx.translate(540, 790);
  ctx.rotate(-0.32);
  ctx.lineWidth = 1.4;
  for (const radius of [488, 600, 720]) {
    ctx.strokeStyle = "#b6ebff50";
    ctx.beginPath();
    ctx.ellipse(0, 0, radius, radius * 0.205, 0, Math.PI, 2 * Math.PI);
    ctx.stroke();
  }
  glow(ctx, 0, 0, 385, "#83d9ffff");
  const planet = ctx.createRadialGradient(89, -122, 89, 0, 0, 287);
  planet.addColorStop(0, "#060e22");
  planet.addColorStop(0.7, "#091e40");
  planet.addColorStop(0.91, "#103874");
  planet.addColorStop(0.984, "#5cbbf6");
  planet.addColorStop(1, "#dbffff");
  ctx.fillStyle = planet;
  ctx.beginPath();
  ctx.arc(0, 0, 287, 0, 2 * Math.PI);
  ctx.fill();
  ctx.save();
  ctx.clip();
  const shadow = ctx.createLinearGradient(0, -270, 0, 265);
  shadow.addColorStop(0, "#00061400");
  shadow.addColorStop(0.35, "#000614a8");
  shadow.addColorStop(1, "#000614");
  ctx.fillStyle = shadow;
  ctx.fillRect(-292, -292, 584, 584);
  ctx.restore();
  for (const radius of [488, 600, 720]) {
    ctx.strokeStyle = radius === 600 ? "#ffb560" : "#b6ebff80";
    ctx.lineWidth = radius === 600 ? 3 : 1.6;
    ctx.beginPath();
    ctx.ellipse(0, 0, radius, radius * 0.205, 0, 0, Math.PI);
    ctx.stroke();
  }
  const x = 600 * Math.cos(0.89), y = 123 * Math.sin(0.89);
  glow(ctx, x, y, 77, "#ff9231ed");
  ctx.fillStyle = "#fff2d6";
  ctx.beginPath();
  ctx.arc(x, y, 10, 0, 2 * Math.PI);
  ctx.fill();
  ctx.restore();
}

export function drawSky(ctx: Surface, flight: boolean) {
  ctx.save();
  if (flight) {
    ctx.beginPath();
    ctx.rect(0, 0, 1080, 540);
    ctx.clip();
  }
  sky(ctx, flight);
  if (flight) flightPath(ctx);
  else orbit(ctx);
  ctx.restore();
}
