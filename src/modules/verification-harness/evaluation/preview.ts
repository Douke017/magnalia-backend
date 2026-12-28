// No .env, database, application bootstrap or provider. Prints only static instructions.
import { loadInstruction } from '../infrastructure/load-instruction.js';
import { rules } from './variants.js';

console.log('Lectura común\n' + loadInstruction('transcripcion'));
console.log('\nComparación A y base de B\n' + loadInstruction('comparacion'));
console.log('\nSolo B · revisión propuesta\n' + rules);
