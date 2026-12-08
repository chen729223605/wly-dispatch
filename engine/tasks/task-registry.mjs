import { task as task1 } from './run.mjs';
import { task as task2 } from './stable.mjs';
import { task as task3 } from './shop-refresh.mjs';
import { task as task4 } from './confidant-talk.mjs';
import { task as task5 } from './largess.mjs';
import { task as task6 } from './login-reward.mjs';
import { task as task7 } from './assistant.mjs';
import { task as task8 } from './military-order.mjs';
import { task as task9 } from './general-training.mjs';
import { task as task10 } from './equipment-strengthen.mjs';
import { task as task11 } from './world-resources.mjs';
import { task as task12 } from './equipment-delegation.mjs';
import { task as task13 } from './supreme-gift.mjs';
import { task as task14 } from './ancient-city.mjs';
import { task as task15 } from './refinement-stone-exchange.mjs';
import { task as task16 } from './arena-challenge.mjs';
import { task as skillDungeon } from './skill-dungeon.mjs';
import { task as forceLevy } from './force-levy.mjs';
import { task as shakeLottery } from './shake-lottery.mjs';
import { task as task17 } from './vitality-rewards.mjs';

// Register newly implemented task modules here. The desktop panel reads the same schema.
export const tasks = [task1, task2, task3, task4, task5, task6, task7, task8, task9, task10, task11, task12, task13, task14, task15, task16, skillDungeon, forceLevy, shakeLottery, task17].sort((a, b) => a.order - b.order);
export const taskById = new Map(tasks.map(task => [task.id, task]));
export const taskCatalog = tasks.map(({ run, ...task }) => ({ ...task, defaultChecked: true }));
