# Supervisor for the local worker: runs the web process (pipeline + cloud sync) and restarts it 30 s
# after it exits. SIGTERM/SIGINT stop it cleanly. Paths default to the production Mac layout and can
# be overridden: SLEEPER_RANK_ROOT, SLEEPER_RANK_NODE, SLEEPER_RANK_DATA_DIR.
import os,shutil,subprocess,time,signal
home=os.path.expanduser('~/.local/share/sleeper-rank')
root=os.environ.get('SLEEPER_RANK_ROOT',os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
node=os.environ.get('SLEEPER_RANK_NODE',os.path.expanduser('~/.nvm/versions/node/v22.22.1/bin/node'))
if not os.path.exists(node):node=shutil.which('node')
os.chdir(root)
env=os.environ.copy();env['DATA_DIR']=os.environ.get('SLEEPER_RANK_DATA_DIR',os.path.join(home,'rebuilt'));env.pop('EXTERNAL_WORKER',None)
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
