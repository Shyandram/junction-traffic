// Japanese sign faces, drawn here from the figures of 標識令 (335M50004002003) 別表第二; sizes in the figures are in cm, the
// paths in units 1000 to the plate's width. Colours as its 備考: 指定方向外進行禁止 and 一方通行 white on blue, 一時停止 white on red,
// 横断歩道 white on blue, 最高速度 and 転回禁止 blue inside a red ring. The paint values are assumed. Same form as FACES of sign-faces.js.
const BLUE = "#1c4a9e", RED = "#c4161c", WHITE = "#ffffff";

const disc = r => `M${500 + r} 500A${r} ${r} 0 1 1 ${500 - r} 500A${r} ${r} 0 1 1 ${500 + r} 500Z`;
const poly = points => `M${points.map(p => p.map(Math.round).join(" ")).join("L")}Z`;
const mirrored = points => points.map(([x, y]) => [1000 - x, y]).reverse();
// 311: a blue disc with a thin white rim round it.
const blue = (...shapes) => [1000, [[WHITE, disc(500)], [BLUE, disc(470)], ...shapes.map(points => [WHITE, poly(points)])]];
// The arrow straight on (figure 135: 52 of 60 long, stem 8), and with the turn to the left of figure 133 (to the right mirrored).
const AHEAD = [[433, 930], [433, 390], [330, 390], [500, 67], [670, 390], [567, 390], [567, 930]];
const AHEAD_LEFT = [[533, 880], [533, 670], [500, 590], [420, 555], [330, 560], [330, 660], [90, 500], [330, 340], [330, 430], [440, 440], [533, 480],
  [533, 390], [430, 390], [600, 67], [770, 390], [667, 390], [667, 880]];
const ring = (...shapes) => [1000, [[WHITE, disc(500)], [RED, disc(480)], [WHITE, disc(350)], ...shapes]];

export const JP_FACES = {
  // 330-A: an inverted triangle 80 on a side, white rim; the words are set on it by sign-art.js.
  jp_stop: [866, [[WHITE, "M31 0L969 0C993 0 1008 27 996 48L527 851C515 871 485 871 473 851L4 48C-8 27 7 0 31 0Z"], [RED, poly([[75, 42], [925, 42], [500, 778]])]]],
  // 303: a red disc, the white bar 50 by 12 of 60.
  jp_no_entry: [1000, [[WHITE, disc(500)], [RED, disc(475)], [WHITE, poly([[85, 400], [915, 400], [915, 600], [85, 600]])]]],
  // 326-B: 35 wide, 60 high, stem 8.
  jp_oneway: [1714, [[BLUE, poly([[0, 0], [1000, 0], [1000, 1714], [0, 1714]])], [WHITE, poly([[50, 50], [950, 50], [950, 1664], [50, 1664]])],
    [BLUE, poly([[80, 80], [920, 80], [920, 1634], [80, 1634]])], [WHITE, poly([[386, 1520], [386, 700], [140, 700], [500, 160], [860, 700], [614, 700], [614, 1520]])]]],
  jp_ahead: blue(AHEAD),
  jp_ahead_left: blue(AHEAD_LEFT),
  jp_ahead_right: blue(mirrored(AHEAD_LEFT)),
  // 313: the U arrow under the red slash.
  jp_no_u_turn: ring([BLUE, "M300 750L300 420C300 160 700 160 700 420L700 520L780 520L645 700L510 520L590 520L590 420C590 310 410 310 410 420L410 750Z"],
    [RED, poly([[220, 290], [290, 220], [780, 710], [710, 780]])]),
  // 323: the number is set on it by sign-art.js.
  jp_speed: ring(),
  // 407-A: a blue pentagon, a white triangle, a walker in blue on two bars.
  jp_crossing: [1000, [[BLUE, poly([[500, 0], [1000, 700], [1000, 950], [950, 1000], [50, 1000], [0, 950], [0, 700]])],
    [WHITE, poly([[500, 90], [930, 860], [70, 860]])],
    [BLUE, "M520 290A50 50 0 1 1 519 290Z"],
    [BLUE, poly([[450, 400], [560, 400], [640, 520], [610, 545], [550, 470], [545, 560], [640, 740], [585, 765], [500, 610], [430, 765], [375, 740], [455, 560], [455, 470], [390, 540], [360, 515]])],
    [BLUE, poly([[220, 790], [780, 790], [800, 825], [200, 825]])]]],
};
