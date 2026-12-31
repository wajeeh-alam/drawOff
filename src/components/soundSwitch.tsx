import { Volume2, VolumeX } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { isMuted, play, setMuted, subscribeMuted } from '../utils/sound';

export function SoundSwitch() {
    const muted = useSyncExternalStore(subscribeMuted, isMuted);
    return (
        <button className="sound-switch" type="button" aria-pressed={!muted} aria-label={muted ? 'Turn sound on' : 'Turn sound off'} title={muted ? 'Sound is off' : 'Sound is on'}
            onClick={() => { setMuted(!muted); if (muted) play('copy'); }}>
            {muted ? <VolumeX size={20} aria-hidden="true" /> : <Volume2 size={20} aria-hidden="true" />}
        </button>
    );
}
