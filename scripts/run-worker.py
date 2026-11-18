import os,subprocess,time,signal
root='/Users/cameron/.local/share/sleeper-rank/app'
node='/Users/cameron/.nvm/versions/node/v22.22.1/bin/node'
os.chdir(root)
env=os.environ.copy();env['DATA_DIR']='/Users/cameron/.local/share/sleeper-rank/rebuilt';env.pop('EXTERNAL_WORKER',None)
child=None
stopping=False
def stop(signum,frame):
 global stopping
 stopping=True
 if child and child.poll() is None:child.terminate()
signal.signal(signal.SIGTERM,stop);signal.signal(signal.SIGINT,stop)
while not stopping:
 child=subprocess.Popen([node,'--max-old-space-size=8192','--env-file=.env.sync','src/server.js'],env=env)
 subprocess.run(['/usr/sbin/taskpolicy','-B','-p',str(child.pid)],check=False)
 code=child.wait();print('Worker exited:',code,flush=True)
 if not stopping:time.sleep(30)
