import { expect, it } from 'vitest';
import { migrateStateSnapshot } from '../src/shared/migrations';

it('normalizes malformed imported session fields and enforces transcript opt out', () => {
 const result = migrateStateSnapshot({ documents:[{id:'only'}], sessions:[{
  id:'s', config:{company:'Studio',documentIds:[4,'a'],saveTranscript:false,model:'deleted'},
  mockConfig:{}, overallScore:{}, transcript:[{id:'t',text:'private'}]
 }] });
 expect(result.documents).toEqual([]);
 expect(result.sessions[0].config).toMatchObject({company:'Studio',documentIds:['a'],model:result.settings.selectedModel});
 expect(result.sessions[0].transcript).toEqual([]);
 expect(result.sessions[0].mockConfig).toBeUndefined();
 expect(result.sessions[0].overallScore).toBeUndefined();
});
