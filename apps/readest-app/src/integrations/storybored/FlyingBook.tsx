import { useId } from 'react';
import styles from './flying-book.module.css';

const bindings = {
  plum: ['#24173d', '#503478', '#9966ad', '#572b75'],
  chestnut: ['#411820', '#852f2d', '#d4693d', '#a42e32'],
} as const;

export function FlyingBook({ tone }: { tone: 'plum' | 'chestnut' }) {
  const id = useId();
  const [shadow, leather, sheen, ribbon] = bindings[tone];
  const paint = (name: string) => `url(#${id}-${name})`;

  return (
    <svg
      aria-hidden='true'
      focusable='false'
      className={styles['book']}
      data-tone={tone}
      viewBox='0 0 252 180'
      fill='none'
      strokeLinejoin='round'
      strokeLinecap='round'
    >
      <defs>
        <linearGradient id={`${id}-binding`} x1='0' y1='0' x2='.9' y2='.65'>
          <stop stopColor={sheen} />
          <stop offset='.38' stopColor={leather} />
          <stop offset='.62' stopColor={shadow} />
          <stop offset='.91' stopColor={leather} />
          <stop offset='1' stopColor={sheen} />
        </linearGradient>
        <linearGradient id={`${id}-edge`}>
          <stop stopColor='#c08655' />
          <stop offset='.17' stopColor='#ffdd9b' />
          <stop offset='.43' stopColor='#99512e' />
          <stop offset='.55' stopColor='#d78f4c' />
          <stop offset='.78' stopColor='#ffdf99' />
          <stop offset='1' stopColor='#b26731' />
        </linearGradient>
        <linearGradient id={`${id}-left`} x1='0' y1='.15' x2='1' y2='.35'>
          <stop stopColor='#ebb17b' />
          <stop offset='.25' stopColor='#ffedcd' />
          <stop offset='.52' stopColor='#fff7e2' />
          <stop offset='.83' stopColor='#f9d5a4' />
          <stop offset='1' stopColor='#b66f4c' />
        </linearGradient>
        <linearGradient id={`${id}-right`} x1='.02' y1='.45' x2='.94' y2='.35'>
          <stop stopColor='#9e5739' />
          <stop offset='.1' stopColor='#dea571' />
          <stop offset='.4' stopColor='#ffe8b6' />
          <stop offset='.76' stopColor='#fff8e4' />
          <stop offset='1' stopColor='#fad4a2' />
        </linearGradient>
        <linearGradient id={`${id}-leaf`} x1='.15' y1='.35' x2='1' y2='.61'>
          <stop stopColor='#c58a60' />
          <stop offset='.35' stopColor='#ffdb9c' />
          <stop offset='.8' stopColor='#fff5d8' />
          <stop offset='1' stopColor='#fffdfa' />
        </linearGradient>
      </defs>

      {/* A projecting leather board, gilded lip and rounded spine. */}
      <path
        d='M1 121 29 39 127 61 227 24 251 105 250 114Q185 110 128 147C123 162 106 164 98 151Q54 123 3 129Z'
        fill={shadow}
        stroke={shadow}
        strokeWidth='1.5'
      />
      <path
        d='M2 120 29 34Q90 31 127 58Q169 27 227 21L250 106Q186 105 127 143C119 155 106 157 97 145Q54 118 2 123Z'
        fill={paint('binding')}
        stroke={leather}
        strokeWidth='2'
      />
      <path
        d='M7 120Q57 115 99 143C107 154 119 152 126 141Q190 102 246 104'
        stroke={paint('edge')}
        strokeWidth='2.6'
      />
      <path d='M102 147Q113 158 124 144M105 153Q113 160 121 151' stroke={sheen} strokeWidth='2' />

      {/* Leaf edges follow the same curved fore-edge as the open spread. */}
      <path
        d='M10 100 34 31 128 54 220 21 240 86 244 101Q174 99 123 137Q113 142 101 139Q56 111 9 117Z'
        fill={paint('edge')}
        stroke='#935332'
        strokeWidth='1.8'
      />
      <g stroke='#fff0c1' strokeWidth='1.5'>
        <path d='M12 114Q55 106 101 135M15 108Q62 102 99 132M45 107Q74 109 96 125' />
        <path d='M126 133Q175 98 241 98M131 127Q183 94 231 94M184 100Q211 90 240 90' />
      </g>
      <path d='M14 110Q66 108 94 132M140 123Q190 95 241 94' stroke='#9d5334' />
      <path
        d='M10 103 34 28Q90 23 128 53Q161 23 221 18L241 87C181 86 151 101 114 136C80 104 42 100 10 103Z'
        fill='#ffe6b7'
        stroke='#b77547'
        strokeWidth='1.7'
      />
      <path
        d='M12 99 34 25Q89 18 128 53Q157 18 216 15L237 83Q166 79 114 135Q83 98 12 99Z'
        fill='#eabd89'
        stroke='#c1895f'
        strokeWidth='1.4'
      />
      <g stroke='#fff5c9' opacity='.7'>
        <path d='M13 105Q33 101 55 107M58 115Q78 119 95 131M133 132Q154 117 170 113M194 104Q213 99 238 101' />
        <path d='M9 115 30 47M243 100 224 31' strokeWidth='1.5' />
      </g>
      <path
        d='M113 130C102 140 107 164 79 169L90 172 85 179C109 171 114 146 119 132Z'
        fill={ribbon}
        stroke={shadow}
        strokeWidth='1.3'
      />
      <path d='M116 135Q107 168 91 172' stroke='#ffcf80' strokeWidth='1.6' />

      {/* Two page faces, with hand-spaced ink and a small gilt ornament. */}
      <path
        d='M114 134C87 99 50 91 15 95L38 19C69 14 107 23 128 52Z'
        fill={paint('left')}
        stroke='#ca8f5d'
        strokeWidth='1.6'
      />
      <path
        d='M114 134Q157 76 234 79L213 10C172 10 143 24 128 52Z'
        fill={paint('right')}
        stroke='#c88a5b'
        strokeWidth='1.6'
      />
      <path
        d='M17 93C54 89 91 100 113 132M117 129Q156 77 232 78M39 20Q95 14 126 52M130 50Q155 12 211 11'
        stroke='#fff7e1'
        strokeWidth='2.4'
      />
      <path d='M128 52 114 133' stroke='#8e492c' opacity='.7' strokeWidth='2.1' />
      <g stroke='#8c5340' strokeWidth='2.2' opacity='.53'>
        <path d='M55 35Q84 36 109 56M53 41Q85 43 107 62M37 47Q73 43 105 68M35 53Q73 50 101 74M33 59Q53 57 70 62' />
        <path d='M33 72Q69 69 98 93M28 79Q65 75 97 99M26 85Q50 82 72 91' />
        <path d='M150 53Q176 31 207 30M148 60Q177 37 209 36M146 68Q178 42 210 42M146 74Q175 52 199 50' />
        <path d='M151 83Q179 61 212 59M141 97Q174 68 215 65M140 104Q155 90 180 81' />
      </g>
      <g fill='#b87a28'>
        <path d='M46 28Q46 36 52 37Q45 37 42 45Q43 37 36 36Q43 36 46 28Z' />
        <path d='M194 16Q186 25 199 23Q190 30 187 24Q185 19 194 16Z' />
      </g>

      <path
        d='M126 51Q109 18 67 14Q60 47 40 86C72 89 92 100 114 131Z'
        fill='#deaa79'
        opacity='.37'
      />
      <path
        d='M130 51Q141 20 191 6Q191 47 208 74C171 74 135 99 114 133Z'
        fill='#d89d60'
        opacity='.32'
      />
      <path
        d='M127 53C112 27 91 19 64 12Q58 47 36 84Q85 87 114 133Z'
        fill={paint('left')}
        fillOpacity='.63'
        stroke='#bc814e'
        strokeWidth='1.3'
      />
      <path
        d='M127 53C140 27 161 17 187 7Q186 40 196 70Q149 80 114 133Z'
        fill={paint('right')}
        fillOpacity='.55'
        stroke='#b97c4a'
        strokeWidth='1.2'
      />
      {/* Both loose leaves hinge at the gutter. Static outlines are the reduced-motion pose. */}
      <path
        className={styles['verso']}
        d='M128 52C120 28 98 17 75 8C73 30 54 62 47 80C77 83 103 104 114 133Z'
        fill={paint('left')}
        fillOpacity='.84'
        stroke='#c99063'
        strokeWidth='1.4'
      />
      <path
        className={styles['recto']}
        d='M128 52C133 25 150 12 171 3C167 24 179 52 176 69C151 80 128 100 114 133Z'
        fill={paint('leaf')}
        fillOpacity='.93'
        stroke='#b87f4c'
        strokeWidth='1.4'
      />
      <g stroke='#9c602e' opacity='.36' strokeWidth='1.85'>
        <path
          className={styles['ink']}
          d='M135 51Q146 32 160 26M134 56Q145 39 160 33M132 64Q144 45 161 39M131 72Q141 56 154 50'
        />
        <path
          className={styles['ink']}
          d='M82 34Q102 39 114 54M80 40Q99 45 113 60M77 46Q98 52 111 66M75 52Q89 55 96 61'
        />
      </g>
      <path
        d='M108 121Q114 124 114 133Q116 122 124 116M207 80Q219 78 230 79M15 95Q30 92 43 94'
        stroke='#fff7d9'
        strokeWidth='1.6'
      />
    </svg>
  );
}
