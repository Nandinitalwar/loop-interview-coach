export type Topic = {
  name: string
  total: number
  mastery: number
  state: 'strong' | 'learning' | 'unassessed'
}

export type ReviewItem = {
  id: number
  category: string
  name: string
  difficulty: 'Easy' | 'Medium' | 'Hard'
  company?: string
  companies?: string[]
  note: string
  status: 'New' | 'Learning' | 'Review' | 'Mastered'
  mistake: string
  due: string
  interval: string
  date?: string
  redone?: string
  resource?: string
  dueISO?: string
  intervalDays?: number
  repetitions?: number
  ease?: number
  lastScore?: number
  updatedAt?: string
}

export const companies = ['Meta', 'Google', 'Amazon', 'Microsoft', 'Apple', 'Netflix', 'Stripe', 'OpenAI']

export const roadmap: Topic[] = [
  { name: 'Arrays & Hashing', total: 9, mastery: 0, state: 'unassessed' },
  { name: 'Two Pointers', total: 5, mastery: 0, state: 'unassessed' },
  { name: 'Sliding Window', total: 6, mastery: 0, state: 'unassessed' },
  { name: 'Stack', total: 6, mastery: 0, state: 'unassessed' },
  { name: 'Binary Search', total: 7, mastery: 0, state: 'unassessed' },
  { name: 'Linked List', total: 11, mastery: 0, state: 'unassessed' },
  { name: 'Trees', total: 15, mastery: 0, state: 'unassessed' },
  { name: 'Heap / Priority Queue', total: 7, mastery: 0, state: 'unassessed' },
  { name: 'Backtracking', total: 10, mastery: 0, state: 'unassessed' },
  { name: 'Tries', total: 3, mastery: 0, state: 'unassessed' },
  { name: 'Graphs', total: 13, mastery: 0, state: 'unassessed' },
  { name: 'Advanced Graphs', total: 6, mastery: 0, state: 'unassessed' },
  { name: '1-D Dynamic Programming', total: 12, mastery: 0, state: 'unassessed' },
  { name: '2-D Dynamic Programming', total: 11, mastery: 0, state: 'unassessed' },
  { name: 'Greedy', total: 8, mastery: 0, state: 'unassessed' },
  { name: 'Intervals', total: 6, mastery: 0, state: 'unassessed' },
  { name: 'Math & Geometry', total: 8, mastery: 0, state: 'unassessed' },
  { name: 'Bit Manipulation', total: 7, mastery: 0, state: 'unassessed' },
]

export const reviews: ReviewItem[] = [
  {
    id: 1,
    category: 'Arrays & Hashing',
    name: 'Two Sum',
    difficulty: 'Easy',
    companies: ['Meta', 'Amazon', 'Microsoft'],
    note: 'Populate the map after checking for the complement.',
    status: 'Review',
    mistake: 'Missed duplicate-value edge case.',
    due: 'Today',
    interval: '3 days',
    date: 'Mar 1, 2024',
    redone: 'Done Mar 19',
    resource: 'Re-test the [3, 3] edge case',
  },
  {
    id: 2,
    category: 'Graphs',
    name: 'Course Schedule',
    difficulty: 'Medium',
    companies: ['Google', 'Meta'],
    note: 'Explain why the recursion-path set detects a cycle.',
    status: 'Learning',
    mistake: 'Confused visited nodes with the active DFS path.',
    due: 'Today',
    interval: '1 day',
    date: 'Mar 8, 2024',
    redone: 'Done Mar 16',
    resource: 'Topological sort + DFS cycle detection',
  },
  {
    id: 3,
    category: 'Sliding Window',
    name: 'Longest Substring Without Repeating Characters',
    difficulty: 'Medium',
    companies: ['Amazon', 'Microsoft', 'Meta'],
    note: 'State the window invariant before coding.',
    status: 'Review',
    mistake: 'Started coding before defining when left advances.',
    due: 'Tomorrow',
    interval: '7 days',
    date: 'Mar 11, 2024',
    redone: 'Done Apr 4',
    resource: 'Microsoft / Meta pattern',
  },
  {
    id: 4,
    category: 'Trees',
    name: 'Binary Tree Level Order Traversal',
    difficulty: 'Medium',
    companies: ['Microsoft', 'Amazon'],
    note: 'Use the queue size to isolate each level.',
    status: 'Mastered',
    mistake: 'None on last two transfer problems.',
    due: 'Jul 30',
    interval: '21 days',
    date: 'Mar 5, 2024',
    redone: '—',
    resource: 'Revise iterative BFS',
  },
  {
    id: 5,
    category: 'Arrays & Hashing',
    name: 'Contains Duplicate',
    difficulty: 'Easy',
    companies: ['Amazon', 'Google', 'Microsoft'],
    note: '',
    status: 'New',
    mistake: '',
    due: 'Unscheduled',
    interval: '—',
    date: '—',
    redone: '—',
    resource: 'Diagnostic problem',
  },
  {
    id: 6,
    category: 'Graphs',
    name: 'Course Schedule',
    difficulty: 'Medium',
    companies: ['Google', 'Meta', 'Microsoft'],
    note: 'Separate the active DFS path from globally visited nodes.',
    status: 'Learning',
    mistake: 'Cycle detection reasoning has not been reviewed yet.',
    due: 'Today',
    interval: '1 day',
    date: '—',
    redone: '—',
    resource: 'DFS cycle detection / topological sort',
  },
]

export const diagnosticQuestions = [
  {
    category: 'Arrays & Hashing',
    title: 'Two Sum',
    prompt: 'Given an integer array and a target, return the indices of two different elements whose values add up to the target. Exactly one valid pair exists.',
    example: 'nums = [2, 7, 11, 15], target = 9  →  [0, 1]',
    leetcodeUrl: 'https://leetcode.com/problems/two-sum/',
    optimalSignals: ['hashmap', 'hash map', 'map<', 'map(', 'map[', 'dict', 'unordered_map'],
    starters: {
      Java: 'class Solution {\n    public int[] twoSum(int[] nums, int target) {\n        // Write your solution here\n        \n    }\n}',
      Python: 'class Solution:\n    def twoSum(self, nums: list[int], target: int) -> list[int]:\n        # Write your solution here\n        pass',
      JavaScript: 'function twoSum(nums, target) {\n  // Write your solution here\n  \n}',
      'C++': 'class Solution {\npublic:\n    vector<int> twoSum(vector<int>& nums, int target) {\n        // Write your solution here\n        \n    }\n};',
      Go: 'func twoSum(nums []int, target int) []int {\n    // Write your solution here\n    \n}',
    },
  },
  {
    category: 'Arrays & Hashing',
    title: 'Contains Duplicate',
    prompt: 'Given an integer array, return true when any value occurs at least twice and false when every element is distinct.',
    example: 'nums = [1, 2, 3, 1]  →  true',
    leetcodeUrl: 'https://leetcode.com/problems/contains-duplicate/',
    optimalSignals: ['hashset', 'hash set', 'set<', 'set(', 'set[', 'unordered_set'],
    starters: {
      Java: 'class Solution {\n    public boolean containsDuplicate(int[] nums) {\n        // Write your solution here\n        \n    }\n}',
      Python: 'class Solution:\n    def containsDuplicate(self, nums: list[int]) -> bool:\n        # Write your solution here\n        pass',
      JavaScript: 'function containsDuplicate(nums) {\n  // Write your solution here\n  \n}',
      'C++': 'class Solution {\npublic:\n    bool containsDuplicate(vector<int>& nums) {\n        // Write your solution here\n        \n    }\n};',
      Go: 'func containsDuplicate(nums []int) bool {\n    // Write your solution here\n    \n}',
    },
  },
]
