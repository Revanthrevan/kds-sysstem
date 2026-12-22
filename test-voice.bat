@echo off
title Smash Board - test the TV voice
cd /d "%~dp0"
echo Testing the voice that is played on the TV. This takes a few seconds...
echo.
node --experimental-sqlite --no-warnings -e "const s=require('./src/speech').create();s.selfTest().then(r=>{if(r.ok){require('fs').writeFileSync('test-voice.wav',r.wav);console.log('WORKS: '+r.method+' ('+r.bytes+' bytes, '+(r.ms/1000).toFixed(1)+' s)');console.log('You should now hear the sentence on this PC. Saved as test-voice.wav');}else{console.log('DOES NOT WORK:');console.log(r.error);}console.log();console.log(JSON.stringify(s.diag(),null,1));})"
if exist test-voice.wav start "" /wait "test-voice.wav"
echo.
pause
