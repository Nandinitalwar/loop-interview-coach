// Pure, dependency-free helpers extracted from server.mjs so they can be unit
// tested without booting the HTTP server or opening the SQLite database.

export function publicUser(user) {
  return { id: user.id, username: user.username, email: user.email, profile: user.profile_json ? JSON.parse(user.profile_json) : null, reviews: user.reviews_json ? JSON.parse(user.reviews_json) : null, topics: user.topics_json ? JSON.parse(user.topics_json) : null }
}

export function fallbackAsk({ question, reviews = [], topics = [] }) {
  const lower = String(question || '').toLowerCase()
  const due = reviews.filter((item) => item.due === 'Today' || item.due === 'Overdue')
  const first = due[0] || reviews.find((item) => item.status === 'New') || reviews[0]
  if (lower.includes('today') || lower.includes('work on') || lower.includes('practice')) return first ? `Start with ${first.name}. It is ${first.due === 'Today' || first.due === 'Overdue' ? 'due for a redo' : 'your next new problem'} in ${first.category}. Spend 25 minutes, then write one sentence about the hardest part.` : 'Start with a new Easy problem in Arrays & Hashing, then record a focused session.'
  if (lower.includes('progress') || lower.includes('doing')) {
    const evidenced = topics.filter((topic) => topic.mastery > 0).length
    return `You have ${evidenced} topic${evidenced === 1 ? '' : 's'} with evidence and ${due.length} problem${due.length === 1 ? '' : 's'} due for review. Your next gain will come from completing one redo and recording the mistake.`
  }
  return first ? `I would start with ${first.name}. Ask me about your plan, your mistakes, or what to review next.` : 'Tell me how much time you have and what interview you are targeting.'
}

export function fallbackHint({ problem, testResult, messages = [] }) {
  const name = String(problem?.name || 'this problem')
  if (testResult?.error) return `Your submission is not running yet. Read the first compiler or runtime error, fix only that issue, and run the smallest case again.`
  if (testResult && testResult.passed < testResult.total) return `You have ${testResult.passed} of ${testResult.total} tests passing. Which edge case in the failing test list would invalidate your current invariant?`
  if (name === 'Two Sum') return 'What information would let you find the complement of the current value in constant time?'
  if (name === 'Contains Duplicate') return 'Can you represent the values you have already seen so that checking membership is constant time?'
  if (name === 'Course Schedule') return 'What is the difference between a node visited anywhere in the graph and a node visited on the current DFS path?'
  if (messages.length === 0) return `Start by stating the invariant for ${name} in one sentence. What must remain true after each iteration?`
  return 'Trace the smallest failing example by hand. Which variable first stops representing the invariant you stated?'
}

export const suites = {
  'two-sum': [
    { input: [2, 7, 11, 15], target: 9, label: 'basic pair' },
    { input: [3, 2, 4], target: 6, label: 'non-adjacent pair' },
    { input: [3, 3], target: 6, label: 'duplicate values' },
    { input: [-3, 4, 3, 90], target: 0, label: 'negative values' },
    { input: [0, 4, 3, 0], target: 0, label: 'two zeroes' },
    { input: [-1, -2, -3, -4, -5], target: -8, label: 'negative target' },
  ],
  'contains-duplicate': [
    { input: [1, 2, 3, 1], expected: true, label: 'duplicate present' },
    { input: [1, 2, 3, 4], expected: false, label: 'all distinct' },
    { input: [1, 1], expected: true, label: 'two equal values' },
    { input: [], expected: false, label: 'empty input' },
    { input: [-1, -2, -1], expected: true, label: 'negative duplicate' },
    { input: [0], expected: false, label: 'single value' },
  ],
  'course-schedule': [
    { courses: 2, prerequisites: [], expected: true, label: 'no prerequisites' },
    { courses: 2, prerequisites: [[1, 0]], expected: true, label: 'single dependency' },
    { courses: 2, prerequisites: [[1, 0], [0, 1]], expected: false, label: 'two-node cycle' },
    { courses: 5, prerequisites: [[1, 0], [2, 1], [3, 2], [4, 3]], expected: true, label: 'long chain' },
    { courses: 3, prerequisites: [[1, 0], [2, 1], [0, 2]], expected: false, label: 'three-node cycle' },
    { courses: 6, prerequisites: [[1, 0], [2, 1], [4, 3], [3, 4]], expected: false, label: 'disconnected cycle' },
  ],
}

export function arr(values, language) {
  if (language === 'Java') return `new int[]{${values.join(',')}}`
  if (language === 'C++') return `vector<int>{${values.join(',')}}`
  if (language === 'Go') return `[]int{${values.join(',')}}`
  return JSON.stringify(values)
}

export function matrix(values, language) {
  if (language === 'Java') return `new int[][]{${values.map((row) => arr(row, language)).join(',')}}`
  if (language === 'C++') return `vector<vector<int>>{${values.map((row) => arr(row, language)).join(',')}}`
  if (language === 'Go') return `[][]int{${values.map((row) => arr(row, language)).join(',')}}`
  return JSON.stringify(values)
}

export function buildHarness(language, problemId, code) {
  const tests = suites[problemId]
  if (!tests) throw new Error('Unknown diagnostic problem.')
  const isTwoSum = problemId === 'two-sum'
  const isDuplicate = problemId === 'contains-duplicate'

  if (language === 'Java') {
    const calls = tests.map((test, index) => isTwoSum
      ? `runTwo(${index}, ${arr(test.input, language)}, ${test.target});`
      : isDuplicate
        ? `runDuplicate(${index}, ${arr(test.input, language)}, ${test.expected});`
        : `runCourse(${index}, ${test.courses}, ${matrix(test.prerequisites, language)}, ${test.expected});`).join('\n')
    const helpers = isTwoSum
      ? `static void runTwo(int i, int[] nums, int target) { try { int[] out = new Solution().twoSum(nums, target); boolean ok = out != null && out.length == 2 && out[0] >= 0 && out[1] >= 0 && out[0] < nums.length && out[1] < nums.length && out[0] != out[1] && nums[out[0]] + nums[out[1]] == target; result(i, ok); } catch (Throwable e) { result(i, false); } }`
      : isDuplicate
        ? `static void runDuplicate(int i, int[] nums, boolean expected) { try { result(i, new Solution().containsDuplicate(nums) == expected); } catch (Throwable e) { result(i, false); } }`
        : `static void runCourse(int i, int courses, int[][] prerequisites, boolean expected) { try { result(i, new Solution().canFinish(courses, prerequisites) == expected); } catch (Throwable e) { result(i, false); } }`
    return {
      file: 'Main.java',
      source: `import java.util.*;\n${code}\nclass Main { static void result(int i, boolean ok) { System.out.println("LOOP_RESULT:" + i + ":" + (ok ? "PASS" : "FAIL")); } ${helpers} public static void main(String[] args) { ${calls} } }`,
      compile: ['javac', ['Main.java']],
      run: ['java', ['Main']],
    }
  }

  if (language === 'Python') {
    const calls = tests.map((test, index) => isTwoSum
      ? `run_two(${index}, ${JSON.stringify(test.input)}, ${test.target})`
      : isDuplicate
        ? `run_duplicate(${index}, ${JSON.stringify(test.input)}, ${test.expected ? 'True' : 'False'})`
        : `run_course(${index}, ${test.courses}, ${JSON.stringify(test.prerequisites)}, ${test.expected ? 'True' : 'False'})`).join('\n')
    const helpers = isTwoSum
      ? `def run_two(i, nums, target):\n    try:\n        out = Solution().twoSum(nums[:], target)\n        ok = isinstance(out, (list, tuple)) and len(out) == 2 and all(isinstance(x, int) and 0 <= x < len(nums) for x in out) and out[0] != out[1] and nums[out[0]] + nums[out[1]] == target\n        result(i, ok)\n    except Exception:\n        result(i, False)`
      : isDuplicate
        ? `def run_duplicate(i, nums, expected):\n    try:\n        result(i, Solution().containsDuplicate(nums[:]) == expected)\n    except Exception:\n        result(i, False)`
        : `def run_course(i, courses, prerequisites, expected):\n    try:\n        result(i, Solution().canFinish(courses, [row[:] for row in prerequisites]) == expected)\n    except Exception:\n        result(i, False)`
    return {
      file: 'main.py',
      source: `${code}\n\ndef result(i, ok): print(f"LOOP_RESULT:{i}:{'PASS' if ok else 'FAIL'}")\n${helpers}\n${calls}\n`,
      run: ['python3', ['main.py']],
    }
  }

  if (language === 'JavaScript') {
    const calls = tests.map((test, index) => isTwoSum
      ? `runTwo(${index}, ${JSON.stringify(test.input)}, ${test.target});`
      : isDuplicate
        ? `runDuplicate(${index}, ${JSON.stringify(test.input)}, ${test.expected});`
        : `runCourse(${index}, ${test.courses}, ${JSON.stringify(test.prerequisites)}, ${test.expected});`).join('\n')
    const helpers = isTwoSum
      ? `function runTwo(i, nums, target) { try { const out = twoSum([...nums], target); const ok = Array.isArray(out) && out.length === 2 && out.every(x => Number.isInteger(x) && x >= 0 && x < nums.length) && out[0] !== out[1] && nums[out[0]] + nums[out[1]] === target; result(i, ok); } catch { result(i, false); } }`
      : isDuplicate
        ? `function runDuplicate(i, nums, expected) { try { result(i, containsDuplicate([...nums]) === expected); } catch { result(i, false); } }`
        : `function runCourse(i, courses, prerequisites, expected) { try { result(i, canFinish(courses, prerequisites.map(row => [...row])) === expected); } catch { result(i, false); } }`
    return {
      file: 'main.js',
      source: `${code}\nfunction result(i, ok) { console.log('LOOP_RESULT:' + i + ':' + (ok ? 'PASS' : 'FAIL')); }\n${helpers}\n${calls}`,
      run: ['node', ['main.js']],
    }
  }

  if (language === 'C++') {
    const calls = tests.map((test, index) => isTwoSum
      ? `{ auto nums = ${arr(test.input, language)}; runTwo(${index}, nums, ${test.target}); }`
      : isDuplicate
        ? `{ auto nums = ${arr(test.input, language)}; runDuplicate(${index}, nums, ${test.expected ? 'true' : 'false'}); }`
        : `{ auto prerequisites = ${matrix(test.prerequisites, language)}; runCourse(${index}, ${test.courses}, prerequisites, ${test.expected ? 'true' : 'false'}); }`).join('\n')
    const helpers = isTwoSum
      ? `void runTwo(int i, vector<int> nums, int target) { try { auto out = Solution().twoSum(nums, target); bool ok = out.size() == 2 && out[0] >= 0 && out[1] >= 0 && out[0] < nums.size() && out[1] < nums.size() && out[0] != out[1] && nums[out[0]] + nums[out[1]] == target; result(i, ok); } catch (...) { result(i, false); } }`
      : isDuplicate
        ? `void runDuplicate(int i, vector<int> nums, bool expected) { try { result(i, Solution().containsDuplicate(nums) == expected); } catch (...) { result(i, false); } }`
        : `void runCourse(int i, int courses, vector<vector<int>> prerequisites, bool expected) { try { result(i, Solution().canFinish(courses, prerequisites) == expected); } catch (...) { result(i, false); } }`
    return {
      file: 'main.cpp',
      source: `#include <algorithm>\n#include <iostream>\n#include <map>\n#include <queue>\n#include <set>\n#include <stack>\n#include <string>\n#include <unordered_map>\n#include <unordered_set>\n#include <vector>\nusing namespace std;\n${code}\nvoid result(int i, bool ok) { cout << "LOOP_RESULT:" << i << ":" << (ok ? "PASS" : "FAIL") << endl; }\n${helpers}\nint main() { ${calls} return 0; }`,
      compile: ['g++', ['-std=c++17', '-O2', 'main.cpp', '-o', 'main']],
      run: ['./main', []],
    }
  }

  if (language === 'Go') {
    const calls = tests.map((test, index) => isTwoSum
      ? `runTwo(${index}, ${arr(test.input, language)}, ${test.target})`
      : isDuplicate
        ? `runDuplicate(${index}, ${arr(test.input, language)}, ${test.expected})`
        : `runCourse(${index}, ${test.courses}, ${matrix(test.prerequisites, language)}, ${test.expected})`).join('\n')
    const helpers = isTwoSum
      ? `func runTwo(i int, nums []int, target int) { defer func(){ if recover()!=nil { result(i, false) } }(); out:=twoSum(append([]int{}, nums...), target); ok:=len(out)==2 && out[0]>=0 && out[1]>=0 && out[0]<len(nums) && out[1]<len(nums) && out[0]!=out[1] && nums[out[0]]+nums[out[1]]==target; result(i, ok) }`
      : isDuplicate
        ? `func runDuplicate(i int, nums []int, expected bool) { defer func(){ if recover()!=nil { result(i, false) } }(); result(i, containsDuplicate(append([]int{}, nums...))==expected) }`
        : `func runCourse(i int, courses int, prerequisites [][]int, expected bool) { defer func(){ if recover()!=nil { result(i, false) } }(); result(i, canFinish(courses, prerequisites)==expected) }`
    return {
      file: 'main.go',
      source: `package main\nimport "fmt"\n${code}\nfunc result(i int, ok bool) { state:="FAIL"; if ok { state="PASS" }; fmt.Printf("LOOP_RESULT:%d:%s\\n", i, state) }\n${helpers}\nfunc main(){ ${calls} }`,
      run: ['go', ['run', 'main.go']],
    }
  }

  throw new Error('Language runner is unavailable.')
}
