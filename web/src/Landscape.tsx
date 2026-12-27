import { useId } from 'react'

/** The same lakeside view frames sign-in, storage and settings. */
export function Landscape({panorama=false}:{panorama?:boolean}) {
  const id = useId()
  const fill = (name: string) => `url(#${id}-${name})`
  const pine = (x: number, y: number, scale: number) =>
    <use key={x} href={`#${id}-pine`} transform={`translate(${x} ${y}) scale(${scale})`}/>
  return <svg aria-hidden="true" className="landscape" viewBox={panorama?'0 222 600 198':'0 0 600 420'} fill="none" preserveAspectRatio={panorama?'none':'xMidYMax slice'}>
    <defs>
      <linearGradient id={id+'-sky'} x2="0" y2="1">
        <stop stopColor="#bdd8ff"/><stop offset=".42" stopColor="#e5edff"/><stop offset=".7" stopColor="#fff1e4"/>
      </linearGradient>
      <linearGradient id={id+'-lake'} x2=".15" y2="1">
        <stop stopColor="#dce8ff"/><stop offset=".35" stopColor="#a4d8fb"/><stop offset="1" stopColor="#578ee7"/>
      </linearGradient>
      <linearGradient id={id+'-rock'} x2=".2" y2="1">
        <stop stopColor="#7296e7"/><stop offset="1" stopColor="#c8dcff"/>
      </linearGradient>
      <linearGradient id={id+'-bank'} x2=".15" y2="1">
        <stop stopColor="#658fea"/><stop offset="1" stopColor="#3051b6"/>
      </linearGradient>
      <radialGradient id={id+'-glow'}>
        <stop stopColor="#fff7dc"/><stop offset="1" stopColor="#fff5d8" stopOpacity="0"/>
      </radialGradient>
      <path id={id+'-pine'} d="M0 0L-14 1l8-11-6 1 7-12h-4l6-10h-3l6-15 6 15H3l6 10H5l7 12-6-1 8 11Z"/>
    </defs>
    <path fill={fill('sky')} d="M0 0h600v420H0z"/>
    <circle cx="390" cy="153" r="125" fill={fill('glow')}/>
    <circle cx="390" cy="153" r="41" fill="#ffb577"/>
    <g fill="white" className="haze">
      <path d="M0 134h178q-5-9-45-9c-19-20-28-25-52-22-26-32-53-18-63-5q-12 7-18 36Z" opacity=".82"/>
      <path d="M59 143h163q-41-9-105-5l-58 5Zm330 35h252v-64q-26-8-55 16c-35-13-66 5-75 18q-33-5-53 18t-69 12Z"/>
      <path d="M319 173h110l-39-5-71 5ZM431 95h143q-15-5-32-5-20-20-37-6-16-3-26 6l-48 5Z" opacity=".7"/>
    </g>
    <g className="swifts" stroke="#4061ad" strokeWidth="2.3" strokeLinecap="round">
      <path d="M246 112q10 0 15 7 6-12 19-14M287 91q6 0 10 4 4-8 13-9M305 131q5-1 9 3 4-7 11-8"/>
    </g>
    <path fill="#b7c5ef" d="M0 219l134-55 89 54 46-19 30 20 49-27 58 19 35-27 90 35 69-45v133H0Z"/>
    <path fill={fill('rock')} d="M0 181l64 21 42-31 18 7 56-45 31 35 21 11 63 52 22-2 57 39 37-31 50-36 19 5 33-33 10 2 53-58 24 16v174H0Z"/>
    <path fill="#f8fbff" d="M64 202l42-31 18 7 56-45 31 35 21 11 63 52-73-41-7 4-30-36-5 10-7-11-14 29-7-6-30 31 10-26-21-5-16 16 2-8ZM461 201l19 5 33-33 10 2 53-58 24 16v20l-24-18-2 23-8-5-32 45 9-27-22 17-7-5-29 30Z"/>
    <path fill="#7da6ee" d="M0 167q58 23 101 60l32-3 52 29 32-1 91 36H0ZM600 165l-56 35-45 48-20 3-18 10-33 4-49 24h221Z"/>
    <path fill={fill('lake')} d="M0 284h600v136H0Z"/>
    <path fill="#ffffff" opacity=".5" d="M134 289h290l-23 6 19 6-67 3 27-10-216 3Zm209 28h101l-69 4Zm-94 48 94-3 18 4Zm110-23 60-5 2 4Z"/>
    <path fill="#6997e5" d="M0 238q86-2 146 36l38 7 49 13H0Zm600-5q-64 5-123 53l-66 6 189 2Z"/>
    <g fill="#4f7cda">
      <path d="M0 250q58-14 123 46l44 11 26 8H0Zm600-19-74 44-11 10-54 23h139Z"/>
      {[0,17,32,59,73,92,123,503,515,548,557,578,595].map((x,i)=>pine(x,x<140?258+x*.37:296-(x-500)*.57,.36+(i*3%5)*.12))}
    </g>
    <g transform="translate(339 308)">
      <g className="sail">
        <path d="M-22 21h40l-6 6h-27Z" fill="#3153b0"/><path d="M0 18V-25l-20 43Z" fill="white"/>
        <path d="M3-14v32h14Z" fill="#ff9467"/>
      </g>
      <path d="M-20 31h33l-5 3h-15Zm12 7H7l-3 4H0Z" fill="#fff" opacity=".6"/>
    </g>
    <path d="M0 294q86-2 188 79l107 19 99 28H0ZM600 286q-69 8-121 63l-66 28-63 43h250Z" fill={fill('bank')}/>
    <g fill="#365ac3">
      {[6,33,49,77,91,116,129,159,180,471,498,508,537,548,579,597].map((x,i)=>pine(x,x<200?312+x*.45:380-(x-470)*.6,.65+(i*5%7)*.21))}
    </g>
    <path fill="#2c499e" d="M0 339q157 4 248 81H0Zm600 0q-91 20-149 81h149Z"/>
    <g fill="#2c499e">{[7,47,64,99,546,556,589].map((x,i)=>pine(x,383,1+(i*4%5)*.43))}</g>
  </svg>
}
