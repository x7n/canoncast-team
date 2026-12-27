import { dispatch } from './dispatch.js'

if (!process.argv[2]) throw Error('Supply the private demo directory')
console.log(await dispatch(process.argv[2]))
