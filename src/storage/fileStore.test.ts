import { MemoryFileStore } from './fileStore'
import { runFileStoreContract } from './fileStoreContract'

runFileStoreContract('MemoryFileStore', async () => new MemoryFileStore())
