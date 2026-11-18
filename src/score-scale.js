// Fixed product scale, independent of the size or best score of the imported field.
// These are explicit design anchors, not statistically fitted probabilities.
export const SCORE_ANCHORS=[[0,0],[20,35],[35,65],[45,80],[55,88],[70,95],[85,98],[100,99.9]];
export const DYNASTY_PERFECT_DIFFICULTY=65;
export const ALGORITHM_VERSION='career-v8';
export const CAREER_WEIGHTS={
 redraft:{winning:25,scoring:35,schedule:15,lineup:20,championships:5},
 dynasty:{winning:25,scoring:30,schedule:15,lineup:25,championships:5}
};
export const CORE_COVERAGE_MINIMUM=0.8;
export const MIN_CORE_GAMES=13;
export function scaleScore(index,{dynasty=false,historyComplete=false,wins=0,losses=0,ties=0,leagueStrengths=[]}={}){
 if(index==null)return null;
 if(!Number.isFinite(index))throw new Error('Score index must be finite');
 const x=Math.max(0,Math.min(100,index));
 const perfect=historyComplete&&wins>0&&losses===0&&ties===0&&x===100&&
  (!dynasty||(leagueStrengths.length>0&&leagueStrengths.every(v=>Number.isFinite(v)&&v>=DYNASTY_PERFECT_DIFFICULTY)));
 if(perfect)return 100;
 for(let i=1;i<SCORE_ANCHORS.length;i++){
  const [lo,a]=SCORE_ANCHORS[i-1],[hi,b]=SCORE_ANCHORS[i];
  if(x<=hi)return Math.min(99.9,Math.round((a+(x-lo)/(hi-lo)*(b-a))*10)/10);
 }
 return 99.9;
}

// A fixed history discount, not a fitted prediction or a change to the raw record.
export const WIN_HISTORY_GAMES=26;
export function historyAdjustedWinning(wins,losses,ties=0){
 const games=wins+losses+ties;
 if(![wins,losses,ties].every(v=>Number.isFinite(v)&&v>=0))throw Error('Invalid career record');
 return {winningHistoryWeight:games/(games+WIN_HISTORY_GAMES),winningScorePct:games?100*(wins+ties*.5)/(games+WIN_HISTORY_GAMES):null};
}
