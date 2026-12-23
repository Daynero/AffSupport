import { Film } from 'lucide-react';
import './ending.lazy.css';
import { Pic, Pics, newsScene } from '../stage';

const uk = {
  title: 'Фінальне відео',
  picture: 'Зображення',
  video: 'Відео',
  end: 'Фінал',
  yours: 'Ваш ролик',
  file: 'фінал',
  press: 'Стиснути',
  done: 'Готово'
};
const en: typeof uk = {
  title: 'Final video',
  picture: 'Image',
  video: 'Video',
  end: 'Ending',
  yours: 'Your video',
  file: 'final',
  press: 'Compress',
  done: 'Done'
};

/** The compressor puts a video, not only a picture, at the end of a clip. */
export default newsScene('ending', {
  ms: 8200,
  still: 6600,
  words: { uk, en },
  View: ({ phone, w }) => (
    <>
      <div className="duo">
        <div className="big">
          <div className="ly" data-n="a">
            <Pic name="manw" />
          </div>
          <div className="ly" data-n="im">
            <div
              className="flat"
              style={{ background: 'linear-gradient(135deg, #ffd3dc, #e07a94)' }}
            />
            <div className="prod">
              <Pic name="bottle" />
            </div>
          </div>
          <div className="ly" data-n="vd">
            <div className="sky">
              <Pic name="sunset" fit="cover" />
            </div>
            <div className="prod" data-n="pr">
              <Pic name="bottle" />
            </div>
          </div>
          <span className="bdg">
            <Film />
            <span data-n="bt" />
          </span>
        </div>
        <div className="wn-pn opt">
          <b className="h">{w.title}</b>
          <div className="sg">
            <i data-n="kn" />
            <span data-n="k0">{w.picture}</span>
            <span data-n="k1">{w.video}</span>
          </div>
          <div className="nmf">
            <Film />
            <span data-n="nm" />
          </div>
          <span className="wn-yb" data-n="go">
            <i data-n="gf" />
            <span data-n="gt" />
          </span>
        </div>
      </div>
      <div className="wn-pn ln">
        <div className="fs">
          <Pics name="man" count={phone ? 5 : 9} />
        </div>
        <div className="tl2">
          <div className="tz" data-n="ti">
            <Pics name="serum" count={4} />
          </div>
          <div className="tz" data-n="tv">
            <Pics name="sunset" count={4} />
          </div>
          <em />
        </div>
        <div className="ph" data-n="ph" />
      </div>
    </>
  ),
  draw(t, s, phone, w) {
    const video = t >= 1500;
    const k = s.seg(t, 1500, 1800);
    const lane = phone ? 338 : 984;
    const cut = phone ? 0.6 : 0.66;
    s.set('kn', { x: k * (s.at('k1')[0] - s.at('k0')[0]) });
    s.on('k0', !video);
    s.on('k1', video);
    s.txt('nm', video ? `${w.file}.mp4` : `${w.file}.jpg`);
    s.o('ti', 1 - k);
    s.o('tv', k);
    const place = t < 3900 ? cut + 0.02 : 0.3 + 0.69 * s.seg(t, 3900, 7300, 'lin');
    const tail = place >= cut;
    s.set('ph', { x: place * lane });
    s.set('a', { s: 1.04, y: 1.4 * Math.sin(t / 230), o: tail ? 0 : 1 });
    s.o('im', tail && !video ? 1 : 0);
    s.o('vd', tail && video ? 1 : 0);
    s.set('pr', {
      y: 9 * Math.sin(t / 330),
      r: 4 * Math.sin(t / 470),
      s: 0.9 + 0.16 * s.seg(t, 5200, 7300, 'out')
    });
    s.txt('bt', tail ? w.end : w.yours);
    s.press('go', t, 2700);
    const done = s.seg(t, 2800, 3750);
    s.set('gf', { sx: done, o: done < 1 ? 0.4 : 0 });
    s.txt('gt', t < 2800 ? w.press : done < 1 ? `${Math.round(done * 100)}%` : w.done);
    const [kx, ky] = s.at('k1', 10, 8);
    const [gx, gy] = s.at('go', 20, 8);
    s.cursor(
      t,
      [
        [0, kx - 50, ky + 110],
        [1350, kx, ky],
        [1800, kx, ky],
        [2550, gx, gy]
      ],
      [1500, 2700],
      200,
      3500
    );
  }
});
