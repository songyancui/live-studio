// 待机图只在本地绘制一次，收到首帧后由真实的监看画面替换。
export function paintPoster(canvas) {
  const c = canvas.getContext('2d');
  const W = 900, H = 506;
  c.scale(canvas.width / W, canvas.height / H);
  c.fillStyle = '#101116';
  c.fillRect(0, 0, W, H);
  function glow(x, y, r, color) {
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, '#fc4b1300');
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);
  }
  glow(628, 238, 300, '#b1361629');
  glow(212, 292, 260, '#de47262b');
  c.fillStyle = '#ffffff08';
  for (let x = 18; x < W; x += 36) c.fillRect(x, 0, .6, H);
  for (let y = 1; y < H; y += 36) c.fillRect(0, y, W, .6);
  c.fillStyle = '#ffffff29';
  for (let x = 90; x < W; x += 144) for (let y = 109; y < H; y += 144) {
    c.fillRect(x - 3, y, 7, .8);
    c.fillRect(x, y - 3, .8, 7);
  }
  c.globalCompositeOperation = 'lighter';
  const peak = x => Math.exp(-x * x);
  function ribbon(curve, count, colors, opacity, dots) {
    const color = c.createLinearGradient(0, 0, W, 0);
    colors.forEach((v, i) => color.addColorStop(i / (colors.length - 1), v));
    c.strokeStyle = c.fillStyle = color;
    c.lineWidth = .82;
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      c.globalAlpha = opacity * (.25 + .75 * Math.sin(t * Math.PI));
      c.beginPath();
      for (let x = 0; x <= W; x += 2) {
        const y = curve(x, t);
        if (dots) {
          if (x % 6 === 0) c.fillRect(x, y, 1.25, 1.25);
        } else c.lineTo(x, y);
      }
      if (!dots) c.stroke();
    }
  }
  const flame = ['#75170c','#ff431e','#ff782c','#ff4d15','#ff791d','#ff3917','#92250d'];
  const red = ['#80171f','#d32a13','#e92622','#ff461d','#a71327'];
  ribbon((x,t) => 291 + 90*t - 142*peak((x-275+230*t)/131) - 133*peak((x-830-102*t)/125)
    + 39*Math.sin(x/81+t*5), 48, red, .48, true);
  ribbon((x,t) => 265 + 55*t + 77*Math.cos(x/103+t*3) - 66*peak((x-260)/120)
    + 31*Math.sin(x/54+t*2), 40, red, .27);
  ribbon((x,t) => 254 + 62*t - 90*peak((x-260+115*t)/106)
    + 81*peak((x-425+70*t)/110) - (142-33*t)*peak((x-618-156*t)/122)
    + 26*Math.sin(x/80+4*t), 55, flame, .61);
  ribbon((x,t) => 326 + 54*t - 88*peak((x-113-80*t)/108) - 122*peak((x-499-128*t)/152)
    + 21*Math.sin(x/71+6*t), 31, flame, .46, true);
  ribbon((x,t) => 240 + 100*t + 53*Math.sin(1.3+x/69+t*3.6) + 53*Math.sin(x/143-t*3.5),
    38, ['#8e221f','#fa2412','#ff420c','#e3270b','#ab1b14'], .28);
  c.globalAlpha = 1;
  let seed = 546;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 850; i++) {
    const x = rnd()*W, y = 265 + (rnd()+rnd()+rnd()-1.5)*153;
    const r = rnd()**4*1.4+.28;
    c.fillStyle = 'rgba(255,98,40,' + (.08 + .57*rnd()) + ')';
    c.fillRect(x,y,r,r);
  }
}
